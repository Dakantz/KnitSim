from __future__ import annotations

import copy
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from typing import Any, Optional

from app.domain.knitting.draft import DRAFT_KINDS, HIGH_LEVEL_KINDS, DraftPattern, compile_draft, is_draft
from app.domain.knitting.patterns_db import PATTERNS_DB, search_patterns
from app.domain.knitting.schema import (
    LOOPS_CONSUMED,
    KnittingPattern,
    RepeatRowsSection,
    RowDefinition,
    RowSection,
    _expand_rows,
    _row_stats,
    check_pattern_math,
    repair_cast_on,
)

HEX_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
NAMED_COLORS: dict[str, str] = {
    "red": "#ef4444",
    "rot": "#ef4444",
    "blue": "#3b82f6",
    "blau": "#3b82f6",
    "green": "#22c55e",
    "grün": "#22c55e",
    "gruen": "#22c55e",
    "yellow": "#eab308",
    "gelb": "#eab308",
    "orange": "#f97316",
    "purple": "#a855f7",
    "lila": "#a855f7",
    "violett": "#a855f7",
    "pink": "#ec4899",
    "rosa": "#ec4899",
    "black": "#111827",
    "schwarz": "#111827",
    "white": "#f8fafc",
    "weiß": "#f8fafc",
    "weiss": "#f8fafc",
    "gray": "#64748b",
    "grey": "#64748b",
    "grau": "#64748b",
    "navy": "#1e3a8a",
    "teal": "#14b8a6",
    "brown": "#92400e",
    "braun": "#92400e",
}


def normalize_color(value: str) -> Optional[str]:
    cleaned = value.strip().lower()
    if HEX_RE.match(cleaned):
        return cleaned
    return NAMED_COLORS.get(cleaned)


MAX_EVENTS = 200
MAX_UV_PAINT = 2000
MAX_ROW_REPEAT = 500
MAX_EXPANDED_ROWS = 2000
MAX_TOOL_LIST_ITEMS = 200
_UV_ADDRESS_RE = re.compile(r"^[A-Za-z0-9_\-:.]{1,64}\|[0-9,]{1,32}\|[0-9]{1,8}$")


def _as_int(value: Any, lo: int, hi: int) -> Optional[int]:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return parsed if lo <= parsed <= hi else None


@dataclass
class Session:
    session_id: str = field(default_factory=lambda: uuid.uuid4().hex)
    user_id: str = "anonymous"
    pattern: Optional[KnittingPattern] = None
    uv_paint: dict[str, Optional[str]] = field(default_factory=dict)
    active_view: str = "pattern"
    context: Optional[dict[str, Any]] = None
    context_text: str = ""
    messages: list[dict[str, Any]] = field(default_factory=list)
    events: list[dict[str, Any]] = field(default_factory=list)
    # `lock` serializes agent turns of one session; `log_lock` guards `events` so UI events can be
    # recorded while a (slow) turn is running.
    lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    log_lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    last_access: float = field(default_factory=time.monotonic)

    def log(self, event: str, data: dict[str, Any]) -> None:
        with self.log_lock:
            self.events.append({"ts": round(time.time(), 3), "event": event, "data": data})
            del self.events[:-MAX_EVENTS]

    def events_snapshot(self) -> list[dict[str, Any]]:
        with self.log_lock:
            return list(self.events)


TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_patterns",
            "description": "Search the built-in knitting pattern database (e.g. scarf, socks, hat, lace, seed stitch).",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "description": "Keywords like scarf, socks, hat, lace, rib"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 10},
                },
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_state",
            "description": "Get the current session pattern summary, section count, stitch-math issues, and active view.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_pattern_at",
            "description": "Inspect a specific section index (0-based) of the current pattern.",
            "parameters": {
                "type": "object",
                "properties": {"section_index": {"type": "integer", "minimum": 0}},
                "required": ["section_index"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "extract_pattern",
            "description": "Extract and load a written knitting pattern description (e.g. pasted instructions for a sock, hat, scarf, or lace swatch) using the grammar-constrained extractor. Use this whenever the user provides written pattern text.",
            "parameters": {
                "type": "object",
                "properties": {
                    "text": {"type": "string", "description": "The full written knitting pattern text to extract"},
                },
                "required": ["text"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_pattern",
            "description": "Replace the current pattern with a small, NEW pattern you design (for pasted written patterns use extract_pattern instead). {cast_on: int, mode: 'FLAT'|'ROUND', color?: '#rrggbb', sections: [...]} where each section is one of {kind:'rib', times, knit, purl} | {kind:'plain', times} | {kind:'color', color} | {kind:'stripes', colors:[...], rows_each} | {kind:'decrease'|'increase', to, per_round, every} | {kind:'bind_off'} | {kind:'row', steps:[{kind:'stitch', stitch:'knit'|'purl'|'yo'|'k2tog'|'ssk'|'m1'|'slip'|'bind_off', count, color?} | {kind:'repeat', times, steps:[{stitch, count}]}]} | {kind:'repeat_rows', times, rows:[{steps:[...]}]}. The server computes stitch counts for rib/plain/decrease/increase. Never use free text or '{...}' placeholders.",
            "parameters": {
                "type": "object",
                "properties": {
                    "pattern": {
                        "type": "object",
                        "properties": {
                            "name": {"type": "string"},
                            "cast_on": {"type": "integer", "minimum": 1},
                            "mode": {"type": "string", "enum": ["FLAT", "ROUND"]},
                            "color": {"type": "string"},
                            "sections": {
                                "type": "array",
                                "minItems": 1,
                                "items": {
                                    "type": "object",
                                    "properties": {
                                        "kind": {"type": "string", "enum": sorted(DRAFT_KINDS)},
                                        "times": {"type": "integer", "minimum": 1},
                                        "rows": {
                                            "type": "array",
                                            "items": {
                                                "type": "object",
                                                "properties": {
                                                    "steps": {"type": "array", "items": {"type": "object", "additionalProperties": True}},
                                                },
                                                "required": ["steps"],
                                            },
                                        },
                                        "steps": {"type": "array", "items": {"type": "object", "additionalProperties": True}},
                                        "knit": {"type": "integer", "minimum": 1},
                                        "purl": {"type": "integer", "minimum": 1},
                                        "stitch": {"type": "string", "enum": ["knit", "purl", "stockinette"]},
                                        "length_cm": {"type": "number"},
                                        "color": {"type": "string"},
                                        "colors": {"type": "array", "items": {"type": "string"}},
                                        "rows_each": {"type": "integer", "minimum": 1},
                                        "to": {"type": "integer", "minimum": 1},
                                        "per_round": {"type": "integer", "minimum": 1},
                                        "every": {"type": "integer", "minimum": 1},
                                        "style": {"type": "string", "enum": ["even", "paired"]},
                                        "from": {"type": "integer", "minimum": 1},
                                        "keep_center": {"type": "integer", "minimum": 1},
                                        "note": {"type": "string"},
                                    },
                                    "required": ["kind"],
                                    "additionalProperties": True,
                                },
                            },
                        },
                        "required": ["cast_on", "mode", "sections"],
                    }
                },
                "required": ["pattern"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit_row",
            "description": "Edit sections or replace a 1-based row range in the current pattern. To replace specific rows (even inside a repeat, e.g. last 10 rows of a 40-row scarf), pass action='replace' with start_row and end_row (1-based inclusive), steps, and optional color.",
            "parameters": {
                "type": "object",
                "properties": {
                    "section_index": {"type": "integer", "minimum": 0},
                    "action": {"type": "string", "enum": ["replace", "insert", "delete", "move"]},
                    "start_row": {"type": "integer", "minimum": 1, "description": "1-based first row to replace (inclusive)"},
                    "end_row": {"type": "integer", "minimum": 1, "description": "1-based last row to replace (inclusive)"},
                    "repeat_times": {"type": "integer", "minimum": 1},
                    "color": {"type": "string", "description": "Optional yarn color (#rrggbb or color name) applied to the new steps"},
                    "steps": {"type": "array", "items": {"type": "object", "additionalProperties": True}},
                    "target_index": {"type": "integer", "minimum": 0},
                },
                "required": ["action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_color",
            "description": "Change yarn color for the whole pattern, a specific 1-based row, or multiple rows at once (hex #rrggbb or English/German color name).",
            "parameters": {
                "type": "object",
                "properties": {
                    "color": {"type": "string"},
                    "row": {"type": "integer", "minimum": 1},
                    "scope": {"type": "string", "enum": ["all", "section"]},
                    "section_index": {"type": "integer", "minimum": 0},
                    "changes": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "row": {"type": "integer", "minimum": 1},
                                "color": {"type": "string"},
                            },
                            "required": ["row", "color"],
                        },
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "fix_pattern",
            "description": "Auto-fix stitch-count mismatches in the current pattern.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "paint_uv",
            "description": "Paint UV chart stitch cells by address ('blockId|pass|ordinal', e.g. 'knit_1|0|3'; 'blockId:pass:ordinal' is also accepted) with a hex or named color.",
            "parameters": {
                "type": "object",
                "properties": {
                    "cells": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "address": {"type": "string"},
                                "color": {"type": "string"},
                            },
                            "required": ["address", "color"],
                        },
                    }
                },
                "required": ["cells"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "load_sample",
            "description": "Load a built-in sample pattern by name (e.g. 'Striped Pattern', 'Mini Hat', 'Ribbing', 'Eyelet Lace', 'Seed Stitch').",
            "parameters": {
                "type": "object",
                "properties": {"name": {"type": "string"}},
                "required": ["name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_cast_on",
            "description": "Change cast-on stitch count, knitting mode (FLAT or ROUND), or base yarn color.",
            "parameters": {
                "type": "object",
                "properties": {
                    "stitches": {"type": "integer", "minimum": 1, "maximum": 5000},
                    "mode": {"type": "string", "enum": ["FLAT", "ROUND"]},
                    "color": {"type": "string"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "add_row",
            "description": "Add a new knitting row (optionally repeated N times) at the end or at a 1-based row position.",
            "parameters": {
                "type": "object",
                "properties": {
                    "stitch": {"type": "string", "enum": ["knit", "purl", "yo", "k2tog", "ssk", "m1", "slip", "bind_off"]},
                    "count": {"type": "integer", "minimum": 1, "maximum": 5000},
                    "color": {"type": "string"},
                    "repeat_times": {"type": "integer", "minimum": 1, "maximum": 100},
                    "position": {"type": "string", "enum": ["start", "end"]},
                },
                "required": ["stitch"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "remove_row",
            "description": "Remove a 1-based row block from the current pattern.",
            "parameters": {
                "type": "object",
                "properties": {"row": {"type": "integer", "minimum": 1}},
                "required": ["row"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "duplicate_row",
            "description": "Duplicate a 1-based row block in the current pattern.",
            "parameters": {
                "type": "object",
                "properties": {"row": {"type": "integer", "minimum": 1}},
                "required": ["row"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "clear_uv_paint",
            "description": "Clear all custom UV chart color paint overrides.",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "history",
            "description": "Undo, redo, or revert to the last valid pattern.",
            "parameters": {
                "type": "object",
                "properties": {"action": {"type": "string", "enum": ["undo", "redo", "revert_valid"]}},
                "required": ["action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "control_simulation",
            "description": "Start or stop the 3D yarn physics simulation.",
            "parameters": {
                "type": "object",
                "properties": {"action": {"type": "string", "enum": ["start", "stop"]}},
                "required": ["action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "set_visuals",
            "description": "Toggle visual overlays and workspace panels (link lines, UV map, 3D nodes, forces, edges, normals).",
            "parameters": {
                "type": "object",
                "properties": {
                    "show_links": {"type": "boolean"},
                    "show_uv": {"type": "boolean"},
                    "show_nodes": {"type": "boolean"},
                    "show_forces": {"type": "boolean"},
                    "show_edges": {"type": "boolean"},
                    "show_normals": {"type": "boolean"},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "export_guide",
            "description": "Open the Export Pattern Guide dialog (knit-by-knit instructions, 3D snapshot, UV chart, PDF).",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "focus_view",
            "description": "Switch or highlight a UI view and optionally select/highlight a 1-based row with link lines.",
            "parameters": {
                "type": "object",
                "properties": {
                    "view": {"type": "string", "enum": ["pattern", "blocks", "code", "preview", "chart"]},
                    "row": {"type": "integer", "minimum": 1},
                },
                "required": ["view"],
            },
        },
    },
]


STITCH_ALIASES: dict[str, str] = {
    "k": "knit",
    "knit": "knit",
    "re": "knit",
    "rechts": "knit",
    "p": "purl",
    "purl": "purl",
    "li": "purl",
    "links": "purl",
    "yo": "yo",
    "umschlag": "yo",
    "k2tog": "k2tog",
    "ssk": "ssk",
    "m1": "m1",
    "m1l": "m1",
    "m1r": "m1",
    "sl": "slip",
    "slip": "slip",
    "bo": "bind_off",
    "bind_off": "bind_off",
    "bindoff": "bind_off",
    "bind off": "bind_off",
    "abketten": "bind_off",
}


def _norm_stitch(value: Any) -> str:
    key = str(value or "knit").strip().lower()
    return STITCH_ALIASES.get(key, key)


def _norm_leaf(leaf: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "stitch": _norm_stitch(leaf.get("stitch")),
        "count": max(1, int(leaf.get("count") or 1)),
    }
    if leaf.get("color"):
        col = normalize_color(str(leaf["color"]))
        if col:
            out["color"] = col
    return out


def _norm_steps(raw_steps: Any, target_width: int) -> list[dict[str, Any]]:
    steps: list[dict[str, Any]] = []
    for item in raw_steps or []:
        if not isinstance(item, dict):
            continue
        if item.get("kind") == "repeat" or ("times" in item and "steps" in item):
            leaves = [_norm_leaf(sub) for sub in (item.get("steps") or []) if isinstance(sub, dict)]
            if leaves:
                steps.append({"kind": "repeat", "times": max(1, int(item.get("times") or 1)), "steps": leaves})
        else:
            leaf = _norm_leaf(item)
            steps.append({"kind": "stitch", **leaf})

    if not steps or target_width <= 0:
        return steps

    if all(s["kind"] == "stitch" and s["stitch"] in ("knit", "purl", "slip") for s in steps):
        consumed = sum(s["count"] for s in steps)
        if 0 < consumed < target_width and target_width % consumed == 0:
            if len(steps) == 1:
                steps[0]["count"] = target_width
            else:
                times = target_width // consumed
                leaves = [{k: v for k, v in s.items() if k != "kind"} for s in steps]
                return [{"kind": "repeat", "times": times, "steps": leaves}]
    return steps


def _normalize_pattern_payload(raw: Any) -> Any:
    if not isinstance(raw, dict):
        return raw
    data = dict(raw)
    mode_raw = str(data.get("mode") or "FLAT").strip().upper()
    data["mode"] = "ROUND" if mode_raw in ("ROUND", "RUND", "IN THE ROUND", "CIRCULAR", "TUBE") else "FLAT"
    cast_on = max(1, int(data.get("cast_on") or 16))
    data["cast_on"] = cast_on
    if data.get("color"):
        col = normalize_color(str(data["color"]))
        if col:
            data["color"] = col
        else:
            data.pop("color", None)
    sections = []
    problems: list[str] = []
    raw_sections = data.get("sections")
    if not isinstance(raw_sections, list) or not raw_sections:
        raise ValueError("pattern.sections must be a non-empty list of section objects")
    for idx, sec in enumerate(raw_sections):
        if not isinstance(sec, dict):
            problems.append(f"sections[{idx}] is {type(sec).__name__} {str(sec)[:30]!r}, not an object (no placeholders like '{{...}}')")
            continue
        kind = sec.get("kind")
        if kind in HIGH_LEVEL_KINDS:
            sections.append(sec)
        elif kind == "repeat_rows" or "rows" in sec:
            rows = []
            for row in sec.get("rows") or []:
                if isinstance(row, dict):
                    norm_s = _norm_steps(row.get("steps"), cast_on)
                    if norm_s:
                        rows.append({"steps": norm_s})
            if rows:
                sections.append({"kind": "repeat_rows", "times": max(1, int(sec.get("times") or 1)), "rows": rows})
            else:
                problems.append(f"sections[{idx}] repeat_rows has no rows with steps")
        elif kind == "row" or "steps" in sec:
            norm_s = _norm_steps(sec.get("steps"), cast_on)
            if norm_s:
                sections.append({"kind": "row", "steps": norm_s})
            else:
                problems.append(f"sections[{idx}] row has no valid steps")
        else:
            problems.append(
                f"sections[{idx}] has keys {sorted(sec)} - expected kind one of {sorted(DRAFT_KINDS)} "
                "(free text like {'row':1,'text':'k2'} is not allowed; use rib/plain/decrease or explicit steps)"
            )
    if problems:
        raise ValueError("Invalid pattern: " + "; ".join(problems[:5]))
    data["sections"] = sections
    return data


def _expand_sections(sections: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One {"steps": [...]} dict per knitted row (1-based row N is index N-1), capped at MAX_EXPANDED_ROWS."""
    expanded: list[dict[str, Any]] = []
    for sec in sections:
        if sec.get("kind") == "repeat_rows":
            times = _as_int(sec.get("times"), 1, MAX_ROW_REPEAT) or 1
            for _ in range(times):
                for row in sec.get("rows") or []:
                    if len(expanded) >= MAX_EXPANDED_ROWS:
                        raise ValueError(f"Pattern exceeds {MAX_EXPANDED_ROWS} expanded rows")
                    expanded.append({"steps": copy.deepcopy(row.get("steps") or [])})
        else:
            if len(expanded) >= MAX_EXPANDED_ROWS:
                raise ValueError(f"Pattern exceeds {MAX_EXPANDED_ROWS} expanded rows")
            expanded.append({"steps": copy.deepcopy(sec.get("steps") or [])})
    return expanded


def _compact_rows(expanded: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Fold runs of identical rows into repeat_rows sections (at most MAX_ROW_REPEAT per section)."""
    compact: list[dict[str, Any]] = []
    i = 0
    while i < len(expanded):
        j = i + 1
        while j < len(expanded) and j - i < MAX_ROW_REPEAT and expanded[j] == expanded[i]:
            j += 1
        if j - i > 1:
            compact.append({"kind": "repeat_rows", "times": j - i, "rows": [expanded[i]]})
        else:
            compact.append({"kind": "row", "steps": expanded[i]["steps"]})
        i = j
    return compact


def _replace_row_range(
    sections: list[dict[str, Any]],
    start_row: int,
    end_row: int,
    replacement_steps: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    expanded = _expand_sections(sections)
    total = len(expanded)
    if total == 0:
        return sections
    lo = max(1, min(start_row, total)) - 1
    hi = max(lo + 1, min(end_row, total))
    for i in range(lo, hi):
        expanded[i] = {"steps": copy.deepcopy(replacement_steps)}
    return _compact_rows(expanded)


def _recolor_row(rows: list[dict[str, Any]], row: int, color: str) -> None:
    if not 1 <= row <= len(rows):
        raise ValueError(f"row {row} out of range (1..{len(rows)})")
    _recolor_steps(rows[row - 1]["steps"], color)


def _pattern_math(pattern: KnittingPattern) -> dict[str, Any]:
    issues = check_pattern_math(pattern)
    return {"math_ok": not issues, "math_issues": issues[:6]}


def _rebuilt_pattern(pattern: KnittingPattern, **changes: Any) -> KnittingPattern:
    """Validated copy of `pattern` with top-level fields replaced (cast_on, mode, color, sections)."""
    data = pattern.model_dump(exclude_none=True)
    data.update({k: v for k, v in changes.items() if v is not None})
    return KnittingPattern.model_validate(data)


def _edit_rows(pattern: KnittingPattern, edit) -> KnittingPattern:
    """Apply `edit(expanded_rows)` to the expanded row list and recompact the pattern."""
    data = pattern.model_dump(exclude_none=True)
    expanded = _expand_sections(data["sections"])
    edit(expanded)
    if not expanded:
        raise ValueError("A pattern needs at least one row")
    return _rebuilt_pattern(pattern, sections=_compact_rows(expanded))


def _row_index(pattern: KnittingPattern, row: int) -> int:
    total = len(_expand_rows(pattern))
    if not 1 <= row <= total:
        raise ValueError(f"row {row} out of range (1..{total})")
    return row - 1


def _normalize_uv_address(raw: str) -> Optional[str]:
    """Canonical 'blockId|passes|ordinal' (see chart.ts stitchAddress); 'blockId:passes:ordinal' is accepted."""
    address = raw.strip()
    if len(address) > 128:
        return None
    if "|" not in address:
        parts = address.rsplit(":", 2)
        if len(parts) == 3 and all(parts):
            address = "|".join(parts)
        else:
            return None
    if address.startswith(("__proto__|", "constructor|", "prototype|")):
        return None
    return address if _UV_ADDRESS_RE.match(address) else None


def _fix_pattern_counts(pattern: KnittingPattern) -> tuple[KnittingPattern, int]:
    """Make every row work exactly the loops on the needle by resizing the last consuming stitch run."""
    pattern, _ = repair_cast_on(pattern)
    data = pattern.model_dump(exclude_none=True)
    expanded = _expand_sections(data["sections"])
    live = pattern.cast_on
    adjusted = 0
    for row in expanded:
        consumed, produced = _row_stats(RowDefinition.model_validate(row).steps)
        if consumed != live:
            for step in reversed(row["steps"]):
                per = LOOPS_CONSUMED.get(step.get("stitch", ""), 0) if step.get("kind") == "stitch" else 0
                delta, rem = divmod(live - consumed, per) if per else (0, 1)
                if per and rem == 0 and 1 <= step["count"] + delta <= 5000:
                    step["count"] += delta
                    adjusted += 1
                    break
            consumed, produced = _row_stats(RowDefinition.model_validate(row).steps)
        live = produced
    return _rebuilt_pattern(pattern, sections=_compact_rows(expanded)), adjusted


def _recolor_steps(steps: list[dict], color: str) -> None:
    for step in steps:
        if step.get("kind") == "repeat":
            for leaf in step.get("steps", []):
                leaf["color"] = color
        else:
            step["color"] = color


def execute_tool(session: Session, name: str, args: dict[str, Any]) -> tuple[dict[str, Any], Optional[dict[str, Any]]]:
    ui_action: Optional[dict[str, Any]] = None

    if name == "search_patterns":
        limit = _as_int(args.get("limit"), 1, 10) or 5
        matches = search_patterns(str(args.get("query", ""))[:200], limit)
        result = {"matches": matches}
    elif name == "get_state":
        if session.context:
            safe_ctx = {
                k: session.context[k]
                for k in ("cast_on", "mode", "total_rows", "mismatches", "rows_summary")
                if k in session.context
            }
            result = {"has_pattern": True, **safe_ctx, "active_view": session.active_view}
        elif not session.pattern:
            result = {"has_pattern": False, "active_view": session.active_view}
        else:
            issues = check_pattern_math(session.pattern)
            result = {
                "has_pattern": True,
                "name": session.pattern.name,
                "cast_on": session.pattern.cast_on,
                "mode": session.pattern.mode,
                "color": session.pattern.color,
                "sections": len(session.pattern.sections),
                "math_ok": len(issues) == 0,
                "math_issues": issues[:6],
                "active_view": session.active_view,
            }
    elif name == "get_pattern_at":
        if not session.pattern:
            result = {"error": "No pattern loaded yet"}
        else:
            idx = int(args.get("section_index", 0))
            if 0 <= idx < len(session.pattern.sections):
                result = {"section_index": idx, "section": session.pattern.sections[idx].model_dump(exclude_none=True)}
            else:
                result = {"error": f"section_index {idx} out of range (0..{len(session.pattern.sections) - 1})"}
    elif name == "set_pattern":
        raw = _normalize_pattern_payload(args.get("pattern"))
        notes: list[str] = []
        if is_draft(raw):
            validated, notes = compile_draft(DraftPattern.model_validate(raw))
        else:
            validated = KnittingPattern.model_validate(raw)
        session.pattern = validated
        issues = check_pattern_math(validated)
        result = {"ok": True, "sections": len(validated.sections), "math_ok": len(issues) == 0, "math_issues": issues[:6], **({"notes": notes[:8]} if notes else {})}
        ui_action = {"type": "set_pattern", "pattern": validated.model_dump(exclude_none=True)}
    elif name == "edit_row":
        if not session.pattern:
            result = {"error": "No pattern loaded yet"}
        else:
            data = session.pattern.model_dump(exclude_none=True)
            sections = data["sections"]
            idx = int(args.get("section_index", 0))
            action = str(args.get("action", "replace"))
            norm_steps = _norm_steps(args.get("steps"), session.pattern.cast_on) if args.get("steps") else []
            if norm_steps and args.get("color"):
                step_col = normalize_color(str(args["color"]))
                if step_col:
                    _recolor_steps(norm_steps, step_col)
            start_row = args.get("start_row")
            end_row = args.get("end_row")
            repeat_times = _as_int(args.get("repeat_times"), 1, MAX_ROW_REPEAT) or 1

            if action == "replace" and norm_steps and (start_row is not None or idx >= len(sections)):
                total_rows = sum(
                    int(s.get("times") or 1) * len(s.get("rows") or []) if s.get("kind") == "repeat_rows" else 1
                    for s in sections
                )
                lo = int(start_row) if start_row is not None else min(total_rows, idx + 1)
                hi = int(end_row) if end_row is not None else (lo + repeat_times - 1 if repeat_times > 1 else total_rows)
                data["sections"] = _replace_row_range(sections, lo, hi, norm_steps)
            elif action == "insert" and norm_steps:
                if repeat_times > 1:
                    new_section = RepeatRowsSection.model_validate(
                        {"kind": "repeat_rows", "times": repeat_times, "rows": [{"steps": norm_steps}]}
                    ).model_dump(exclude_none=True)
                else:
                    new_section = RowSection.model_validate({"kind": "row", "steps": norm_steps}).model_dump(exclude_none=True)
                sections.insert(max(0, min(idx, len(sections))), new_section)
            elif action == "delete" and 0 <= idx < len(sections) and len(sections) > 1:
                sections.pop(idx)
            elif action == "move" and 0 <= idx < len(sections):
                target = max(0, min(int(args.get("target_index", 0)), len(sections) - 1))
                moved = sections.pop(idx)
                sections.insert(target, moved)
            elif action == "replace" and 0 <= idx < len(sections) and norm_steps:
                if repeat_times > 1:
                    sections[idx] = RepeatRowsSection.model_validate(
                        {"kind": "repeat_rows", "times": repeat_times, "rows": [{"steps": norm_steps}]}
                    ).model_dump(exclude_none=True)
                else:
                    sections[idx] = RowSection.model_validate({"kind": "row", "steps": norm_steps}).model_dump(exclude_none=True)
            else:
                result = {
                    "error": f"Invalid edit_row action={action} at index={idx} (sections: 0..{len(sections) - 1}; pass start_row/end_row and steps to replace specific rows)"
                }
                if hasattr(session, "log"):
                    session.log("tool_call", {"tool": name, "args": args, "result": result})
                return result, None
            session.pattern = KnittingPattern.model_validate(data)
            issues = check_pattern_math(session.pattern)
            result = {"ok": True, "sections": len(session.pattern.sections), "math_ok": len(issues) == 0, "math_issues": issues[:6]}
            ui_action = {"type": "set_pattern", "pattern": session.pattern.model_dump(exclude_none=True)}
    elif name == "set_color":
        raw_changes = args.get("changes")
        if isinstance(raw_changes, list) and raw_changes:
            normalized: list[dict[str, Any]] = []
            for item in raw_changes[:MAX_TOOL_LIST_ITEMS]:
                if not isinstance(item, dict):
                    continue
                col = normalize_color(str(item.get("color", "")))
                row = _as_int(item.get("row"), 1, MAX_EXPANDED_ROWS)
                if col and row is not None:
                    normalized.append({"row": row, "color": col})
            if not normalized:
                result = {"error": "No valid {row, color} entries provided"}
            else:
                if session.pattern:
                    session.pattern = _edit_rows(session.pattern, lambda rows: [_recolor_row(rows, c["row"], c["color"]) for c in normalized])
                result = {"ok": True, "applied": normalized}
                ui_action = {"type": "set_color", "changes": normalized}
        else:
            color = normalize_color(str(args.get("color", "")))
            row = _as_int(args.get("row"), 1, MAX_EXPANDED_ROWS)
            if not color:
                result = {"error": f"Unsupported color: {args.get('color')}. Use #rrggbb or a basic color name."}
            elif row is not None:
                if session.pattern:
                    session.pattern = _edit_rows(session.pattern, lambda rows: _recolor_row(rows, row, color))
                result = {"ok": True, "color": color, "row": row}
                ui_action = {"type": "set_color", "color": color, "row": row}
            elif not session.pattern:
                result = {"ok": True, "color": color, "scope": "all"}
                ui_action = {"type": "set_color", "color": color}
            else:
                data = session.pattern.model_dump(exclude_none=True)
                scope = str(args.get("scope", "all"))
                if scope == "section":
                    idx = int(args.get("section_index", 0))
                    if 0 <= idx < len(data["sections"]):
                        sec = data["sections"][idx]
                        if sec["kind"] == "repeat_rows":
                            for r in sec["rows"]:
                                _recolor_steps(r["steps"], color)
                        else:
                            _recolor_steps(sec["steps"], color)
                else:
                    data["color"] = color
                    for sec in data["sections"]:
                        if sec["kind"] == "repeat_rows":
                            for r in sec["rows"]:
                                _recolor_steps(r["steps"], color)
                        else:
                            _recolor_steps(sec["steps"], color)
                session.pattern = KnittingPattern.model_validate(data)
                result = {"ok": True, "color": color, "scope": scope}
                ui_action = {"type": "set_pattern", "pattern": session.pattern.model_dump(exclude_none=True)}
    elif name == "fix_pattern":
        result = {"ok": True}
        if session.pattern:
            session.pattern, adjusted = _fix_pattern_counts(session.pattern)
            result = {"ok": True, "adjusted_rows": adjusted, **_pattern_math(session.pattern)}
        ui_action = {"type": "fix_pattern"}
    elif name == "paint_uv":
        changes: dict[str, Optional[str]] = {}
        skipped = 0
        raw_cells = args.get("cells")
        cells = raw_cells[:MAX_TOOL_LIST_ITEMS] if isinstance(raw_cells, list) else []
        for item in cells:
            if not isinstance(item, dict):
                skipped += 1
                continue
            address = _normalize_uv_address(str(item.get("address", "")))
            color = normalize_color(str(item.get("color", "")))
            if not address or not color or (address not in session.uv_paint and len(session.uv_paint) >= MAX_UV_PAINT):
                skipped += 1
                continue
            changes[address] = color
            session.uv_paint[address] = color
        result = {"ok": True, "painted": len(changes), **({"skipped": skipped} if skipped else {})}
        if changes:
            ui_action = {"type": "paint_uv", "changes": changes}
    elif name == "load_sample":
        sample_name = str(args.get("name") or "").strip()
        if not sample_name or len(sample_name) > 100:
            result = {"error": "Field 'name' must be 1..100 characters"}
        else:
            known = next((e for e in PATTERNS_DB if sample_name.lower() in (e["id"].lower(), e["name"].lower())), None)
            result = {"ok": True, "sample": sample_name}
            if known:
                session.pattern = KnittingPattern.model_validate(known["pattern"])
                result.update(_pattern_math(session.pattern))
                ui_action = {"type": "set_pattern", "pattern": session.pattern.model_dump(exclude_none=True)}
            else:
                ui_action = {"type": "load_sample", "name": sample_name}
    elif name == "set_cast_on":
        patch: dict[str, Any] = {}
        if args.get("stitches") is not None:
            parsed_sts = _as_int(args["stitches"], 1, 5000)
            if parsed_sts is None:
                result = {"error": "stitches must be an integer between 1 and 5000"}
                if hasattr(session, "log"):
                    session.log("tool_call", {"tool": name, "args": args, "result": result})
                return result, None
            patch["stitches"] = parsed_sts
        if args.get("mode") in ("FLAT", "ROUND"):
            patch["mode"] = str(args["mode"])
        if args.get("color"):
            col = normalize_color(str(args["color"]))
            if not col:
                result = {"error": f"Unsupported color: {args.get('color')}"}
                if hasattr(session, "log"):
                    session.log("tool_call", {"tool": name, "args": args, "result": result})
                return result, None
            patch["color"] = col
        result = {"ok": True, **patch}
        if session.pattern:
            session.pattern = _rebuilt_pattern(
                session.pattern, cast_on=patch.get("stitches"), mode=patch.get("mode"), color=patch.get("color")
            )
            result.update(_pattern_math(session.pattern))
        ui_action = {"type": "set_cast_on", **patch}
    elif name == "add_row":
        stitch = _norm_stitch(args.get("stitch"))
        if stitch not in LOOPS_CONSUMED:
            result = {"error": f"Unknown stitch '{stitch}' (use one of {sorted(LOOPS_CONSUMED)})"}
            if hasattr(session, "log"):
                session.log("tool_call", {"tool": name, "args": args, "result": result})
            return result, None
        color = normalize_color(str(args.get("color", ""))) if args.get("color") else None
        count: Optional[int] = None
        if args.get("count") is not None:
            count = _as_int(args["count"], 1, 5000)
            if count is None:
                result = {"error": "count must be an integer between 1 and 5000"}
                if hasattr(session, "log"):
                    session.log("tool_call", {"tool": name, "args": args, "result": result})
                return result, None
        repeat_times = _as_int(args.get("repeat_times"), 1, MAX_ROW_REPEAT) or 1
        position = "start" if args.get("position") == "start" else "end"
        result = {"ok": True, "stitch": stitch, "count": count, "repeat_times": repeat_times, "position": position}
        if session.pattern:
            # Default width: the loops currently on the needle at the insertion point.
            live = session.pattern.cast_on if position == "start" else _expand_rows(session.pattern)[-1][1]
            per = LOOPS_CONSUMED[stitch]
            step = {"kind": "stitch", "stitch": stitch, "count": count or max(1, live // per if per else live)}
            if color:
                step["color"] = color
            row = {"steps": [step]}
            section = {"kind": "repeat_rows", "times": repeat_times, "rows": [row]} if repeat_times > 1 else {"kind": "row", **row}
            data = session.pattern.model_dump(exclude_none=True)
            data["sections"].insert(0 if position == "start" else len(data["sections"]), section)
            session.pattern = KnittingPattern.model_validate(data)
            result.update(_pattern_math(session.pattern))
        ui_action = {
            "type": "add_row",
            "stitch": stitch,
            "count": count,
            "color": color,
            "repeat_times": repeat_times,
            "position": position,
        }
    elif name in ("remove_row", "duplicate_row"):
        row = int(args.get("row") or 0)
        if row < 1:
            result = {"error": "row must be >= 1"}
        else:
            if session.pattern:
                idx = _row_index(session.pattern, row)
                if name == "remove_row":
                    session.pattern = _edit_rows(session.pattern, lambda rows: rows.pop(idx))
                else:
                    session.pattern = _edit_rows(session.pattern, lambda rows: rows.insert(idx + 1, copy.deepcopy(rows[idx])))
            result = {"ok": True, "row": row, **(_pattern_math(session.pattern) if session.pattern else {})}
            ui_action = {"type": name, "row": row}
    elif name == "clear_uv_paint":
        session.uv_paint.clear()
        result = {"ok": True}
        ui_action = {"type": "clear_uv_paint"}
    elif name == "history":
        action = str(args.get("action") or "undo").strip().lower()
        if action not in ("undo", "redo", "revert_valid"):
            result = {"error": f"Invalid history action {action!r}; expected undo, redo, or revert_valid"}
        else:
            result = {"ok": True, "action": action}
            ui_action = {"type": "history", "action": action}
    elif name == "control_simulation":
        action = str(args.get("action") or "start").strip().lower()
        if action not in ("start", "stop"):
            result = {"error": f"Invalid simulation action {action!r}; expected start or stop"}
        else:
            result = {"ok": True, "action": action}
            ui_action = {"type": "control_simulation", "action": action}
    elif name == "set_visuals":
        settings = {k: bool(v) for k, v in args.items() if k in ("show_links", "show_uv", "show_nodes", "show_forces", "show_edges", "show_normals")}
        result = {"ok": True, **settings}
        ui_action = {"type": "set_visuals", **settings}
    elif name == "export_guide":
        result = {"ok": True}
        ui_action = {"type": "export_guide"}
    elif name == "focus_view":
        view = str(args.get("view", "pattern")).strip().lower()
        if view not in ("pattern", "blocks", "code", "preview", "chart"):
            result = {"error": f"Invalid view {view!r}; expected pattern, blocks, code, preview, or chart"}
        else:
            raw_row = args.get("row")
            row: Optional[int] = None
            if raw_row is not None and not isinstance(raw_row, bool):
                try:
                    parsed_row = int(raw_row)
                    if 1 <= parsed_row <= 2000:
                        row = parsed_row
                except (TypeError, ValueError):
                    pass
            session.active_view = view
            result = {"ok": True, "view": view, **({"row": row} if row else {})}
            ui_action = {"type": "focus_view", "view": view, **({"row": row} if row else {})}
    else:
        result = {"error": f"Unknown tool: {name}"}

    if hasattr(session, "log"):
        session.log("tool_call", {"tool": name, "args": args, "result": result})
    return result, ui_action
