"""Pattern drafts: a higher-level pattern format that the server expands into KnittingPattern.

A small model transcribes the written pattern ("rib 20 rounds", "stripes 4 lilac / 4 cream",
"decrease to 36, every 2nd round, 4 per round") and this module does all the stitch arithmetic,
so every compiled row matches the live stitch count by construction.

The frontend has a TypeScript twin in knitviz-frontend/src/knitting/patternDraft.ts; keep the
two in step (draft_selftest.py and knitviz-tests cover the same sock fixture).
"""

from __future__ import annotations

import math
import re
from typing import Annotated, Any, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field

from app.domain.knitting.schema import (
    LOOPS_CONSUMED,
    LOOPS_PRODUCED,
    KnittingPattern,
    ModeLiteral,
    RepeatRowsSection,
    RowSection,
    _row_stats,
)

HEX = r"^#[0-9a-fA-F]{6}$"
MAX_DRAFT_ROWS = 2000
MAX_PERIOD = 8


class ColorSection(BaseModel):
    kind: Literal["color"]
    color: str = Field(pattern=HEX)


class StripesSection(BaseModel):
    kind: Literal["stripes"]
    colors: list[Annotated[str, Field(pattern=HEX)]] = Field(min_length=2, max_length=8)
    rows_each: int = Field(ge=1, le=100)


class RibSection(BaseModel):
    kind: Literal["rib"]
    times: int = Field(ge=1, le=500)
    knit: int = Field(ge=1, le=20)
    purl: int = Field(ge=1, le=20)


class PlainSection(BaseModel):
    kind: Literal["plain"]
    times: Optional[int] = Field(default=None, ge=1, le=500)
    length_cm: Optional[float] = Field(default=None, gt=0, le=500)
    stitch: Literal["knit", "purl", "stockinette"] = "knit"


class ShapeSection(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    kind: Literal["decrease", "increase"]
    to: int = Field(ge=1, le=5000)
    per_round: int = Field(ge=1, le=64)
    every: int = Field(default=1, ge=1, le=20)
    style: Literal["even", "paired"] = "even"
    start: Optional[int] = Field(default=None, ge=1, le=5000, alias="from")
    keep_center: Optional[int] = Field(default=None, ge=1, le=5000)


class BindOffSection(BaseModel):
    kind: Literal["bind_off"]


class SkipSection(BaseModel):
    kind: Literal["skip"]
    note: str = Field(max_length=200)


DraftSection = Annotated[
    Union[
        RowSection,
        RepeatRowsSection,
        ColorSection,
        StripesSection,
        RibSection,
        PlainSection,
        ShapeSection,
        BindOffSection,
        SkipSection,
    ],
    Field(discriminator="kind"),
]

DRAFT_KINDS = {"row", "repeat_rows", "color", "stripes", "rib", "plain", "decrease", "increase", "bind_off", "skip"}
HIGH_LEVEL_KINDS = DRAFT_KINDS - {"row", "repeat_rows"}


class DraftPattern(BaseModel):
    name: Optional[str] = None
    cast_on: int = Field(ge=1, le=5000)
    mode: ModeLiteral
    color: Optional[str] = Field(default=None, pattern=HEX)
    rows_per_10cm: Optional[float] = Field(default=None, gt=0, le=200)
    sections: list[DraftSection] = Field(min_length=1, max_length=200)


def _st(stitch: str, count: int) -> Optional[dict[str, Any]]:
    return {"kind": "stitch", "stitch": stitch, "count": count} if count > 0 else None


def _steps(*items: Optional[dict[str, Any]]) -> list[dict[str, Any]]:
    return [item for item in items if item]


def _steps_stats(steps: list[dict[str, Any]]) -> tuple[int, int]:
    return _row_stats(RowSection(kind="row", steps=steps).steps)


class _Compiler:
    def __init__(self, draft: DraftPattern) -> None:
        self.draft = draft
        self.live = draft.cast_on
        self.rows: list[list[dict[str, Any]]] = []
        self.notes: list[str] = []
        self.color = draft.color
        self.stripes: Optional[StripesSection] = None
        self.stripe_row = 0
        self.flat = draft.mode == "FLAT"

    def _ws(self) -> bool:
        # Conventional numbering: odd rows (1-based) are RS, even rows WS. Only matters flat.
        return self.flat and len(self.rows) % 2 == 1

    def _fill(self) -> str:
        return "purl" if self._ws() else "knit"

    def _next_color(self) -> Optional[str]:
        if self.stripes:
            idx = (self.stripe_row // self.stripes.rows_each) % len(self.stripes.colors)
            self.stripe_row += 1
            return self.stripes.colors[idx]
        return self.color

    def emit(self, steps: list[dict[str, Any]]) -> None:
        if len(self.rows) >= MAX_DRAFT_ROWS:
            raise ValueError(f"Pattern expands to more than {MAX_DRAFT_ROWS} rows")
        if not steps:
            return
        color = self._next_color()
        out: list[dict[str, Any]] = []
        for step in steps:
            step = {**step}
            if step.get("kind") == "repeat":
                step["steps"] = [
                    {**leaf, **({"color": color} if color and not leaf.get("color") else {})} for leaf in step["steps"]
                ]
            elif color and not step.get("color"):
                step["color"] = color
            out.append(step)
        consumed, produced = _steps_stats(out)
        if consumed != self.live:
            self.notes.append(f"Row {len(self.rows) + 1} works {consumed} loops but {self.live} are on the needle")
        self.rows.append(out)
        self.live = produced

    def plain_row(self, stitch: str = "knit") -> list[dict[str, Any]]:
        if stitch == "stockinette":
            stitch = self._fill()
        return _steps(_st(stitch, self.live))

    def rib_row(self, k: int, p: int) -> list[dict[str, Any]]:
        unit = k + p
        reps, rem = divmod(self.live, unit)
        seq: list[tuple[str, int]] = []
        if reps:
            seq.extend([("knit", k), ("purl", p)] * reps)
        if rem:
            seq.append(("knit", min(rem, k)))
            if rem > k:
                seq.append(("purl", rem - k))
        if self._ws():
            seq = [("purl" if s == "knit" else "knit", n) for s, n in reversed(seq)]
        if reps >= 2 and not rem and not self._ws():
            return [{"kind": "repeat", "times": reps, "steps": [{"stitch": "knit", "count": k}, {"stitch": "purl", "count": p}]}]
        if reps >= 2 and not rem:
            return [{"kind": "repeat", "times": reps, "steps": [{"stitch": "knit", "count": p}, {"stitch": "purl", "count": k}]}]
        return [s for s in (_st(name, n) for name, n in seq) if s]

    def _segments(self, parts: int) -> list[int]:
        base, extra = divmod(self.live, parts)
        return [base + 1] * extra + [base] * (parts - extra)

    def decrease_row(self, d: int, style: str, keep_center: Optional[int]) -> list[dict[str, Any]]:
        fill = self._fill()
        if style == "paired" and d == 2:
            center = keep_center or self.live // 2
            sides = self.live - center
            a = (sides + 1) // 2
            b = sides - a
            if a >= 3 and b >= 3:
                return _steps(
                    _st(fill, a - 3), _st("k2tog", 1), _st(fill, 1), _st(fill, center), _st(fill, 1), _st("ssk", 1), _st(fill, b - 3)
                )
        steps: list[dict[str, Any]] = []
        for size in self._segments(d):
            steps.extend(_steps(_st(fill, size - 2), _st("k2tog", 1)))
        return steps

    def increase_row(self, d: int) -> list[dict[str, Any]]:
        fill = self._fill()
        steps: list[dict[str, Any]] = []
        for size in self._segments(d):
            steps.extend(_steps(_st(fill, size), _st("m1", 1)))
        return steps

    def shape(self, sec: ShapeSection) -> None:
        decreasing = sec.kind == "decrease"
        start = sec.start or self.live
        if start != self.live:
            self.notes.append(
                f"{sec.kind.capitalize()} from {start} to {sec.to}: {self.live} stitches are on the needle "
                "(likely after a skipped section); shaping starts from the live count"
            )
        valid = (self.live > sec.to) if decreasing else (self.live < sec.to)
        if not valid:
            # Keep the length of the section: the same number of rounds, worked plain.
            n_shape = math.ceil(abs(start - sec.to) / sec.per_round)
            for _ in range(n_shape * sec.every):
                self.emit(self.plain_row("stockinette"))
            if n_shape:
                self.notes.append(f"{sec.kind.capitalize()} to {sec.to} worked as {n_shape * sec.every} plain rounds")
            return
        guard = 0
        while (self.live > sec.to) if decreasing else (self.live < sec.to):
            guard += 1
            if guard > 500:
                break
            if decreasing:
                d = min(sec.per_round, self.live - sec.to, self.live // 2)
                if d < 1:
                    self.notes.append(f"Cannot decrease below {self.live} stitches")
                    break
                self.emit(self.decrease_row(d, sec.style, sec.keep_center))
            else:
                d = min(sec.per_round, sec.to - self.live, max(1, self.live))
                self.emit(self.increase_row(d))
            for _ in range(sec.every - 1):
                self.emit(self.plain_row("stockinette"))

    def rows_for_length(self, sec: PlainSection) -> int:
        if sec.times:
            return sec.times
        if sec.length_cm and self.draft.rows_per_10cm:
            return max(1, round(sec.length_cm * self.draft.rows_per_10cm / 10))
        self.notes.append("Plain section without times or row gauge: worked 1 row")
        return 1

    def run(self) -> tuple[KnittingPattern, list[str]]:
        for sec in self.draft.sections:
            if isinstance(sec, ColorSection):
                self.color = sec.color
                self.stripes = None
            elif isinstance(sec, StripesSection):
                self.stripes = sec
                self.stripe_row = 0
            elif isinstance(sec, RowSection):
                self.emit([s.model_dump(exclude_none=True) for s in sec.steps])
            elif isinstance(sec, RepeatRowsSection):
                for _ in range(sec.times):
                    for row in sec.rows:
                        self.emit([s.model_dump(exclude_none=True) for s in row.steps])
            elif isinstance(sec, RibSection):
                for _ in range(sec.times):
                    self.emit(self.rib_row(sec.knit, sec.purl))
            elif isinstance(sec, PlainSection):
                for _ in range(self.rows_for_length(sec)):
                    self.emit(self.plain_row(sec.stitch))
            elif isinstance(sec, ShapeSection):
                self.shape(sec)
            elif isinstance(sec, BindOffSection):
                if self.live > 0:
                    self.emit(_steps(_st("bind_off", self.live)))
            elif isinstance(sec, SkipSection):
                self.notes.append(f"Skipped (not supported yet): {sec.note}")
        if not self.rows:
            raise ValueError("Pattern has no rows after expansion")
        base_color = self.draft.color or next(
            (s.color for s in self.draft.sections if isinstance(s, ColorSection)),
            next((s.colors[0] for s in self.draft.sections if isinstance(s, StripesSection)), None),
        )
        pattern = KnittingPattern.model_validate(
            {
                **({"name": self.draft.name} if self.draft.name else {}),
                "cast_on": self.draft.cast_on,
                "mode": self.draft.mode,
                **({"color": base_color} if base_color else {}),
                "sections": compress_rows(self.rows),
            }
        )
        return pattern, self.notes


def compress_rows(rows: list[list[dict[str, Any]]]) -> list[dict[str, Any]]:
    """Run-length compress expanded rows; also folds short periods (e.g. 4+4 stripes) into one repeat."""
    out: list[dict[str, Any]] = []
    i = 0
    n = len(rows)
    while i < n:
        best_p, best_m, best_cover = 1, 1, 1
        for p in range(1, MAX_PERIOD + 1):
            if i + 2 * p > n:
                break
            m = 1
            while i + (m + 1) * p <= n and rows[i + m * p : i + (m + 1) * p] == rows[i : i + p] and m < 500:
                m += 1
            if m >= 2 and p * m > best_cover:
                best_p, best_m, best_cover = p, m, p * m
        if best_m >= 2:
            out.append({"kind": "repeat_rows", "times": best_m, "rows": [{"steps": r} for r in rows[i : i + best_p]]})
            i += best_p * best_m
        else:
            out.append({"kind": "row", "steps": rows[i]})
            i += 1
    return out


def is_draft(raw: Any) -> bool:
    return isinstance(raw, dict) and any(
        isinstance(s, dict) and s.get("kind") in HIGH_LEVEL_KINDS for s in (raw.get("sections") or [])
    )


def compile_draft(draft: DraftPattern) -> tuple[KnittingPattern, list[str]]:
    return _Compiler(draft).run()


def draft_json_schema() -> dict[str, Any]:
    """OpenAI `strict: true` compatible schema keeping nullable `color` in `required` so servers never drop it."""
    schema = DraftPattern.model_json_schema()
    required = list(schema.get("required") or [])
    if "color" not in required:
        required.append("color")
    schema["required"] = required
    return schema


_PATTERN_WORDS = re.compile(
    r"cast on|bind off|k2tog|ssk|\bpurl\b|\bknit\b|\brib\b|\brounds?\b|\brows?\b|stitches|anschlag|maschen|runden?\b|reihen?\b|abketten",
    re.IGNORECASE,
)
_STRONG_ROUND = re.compile(r"in the round|join (?:it )?in|\bdpns?\b|circular needle|in runden|zur runde", re.IGNORECASE)
_ROUND_WORDS = re.compile(r"\brounds?\b|\brunden?\b", re.IGNORECASE)
_FLAT_WORDS = re.compile(r"\bRS\b|\bWS\b|right side|wrong side|hinreihe|rückreihe", re.IGNORECASE)


def looks_like_pattern(text: str) -> bool:
    """A pasted written pattern rather than a chat command (used to route straight to the extractor)."""
    return len(text) >= 300 and len(_PATTERN_WORDS.findall(text)) >= 4


def infer_mode(text: str) -> Optional[str]:
    """The cast-on mode a written pattern starts in; a sock with a flat heel is still a ROUND piece."""
    if _STRONG_ROUND.search(text):
        return "ROUND"
    rounds = len(_ROUND_WORDS.findall(text))
    flat = len(_FLAT_WORDS.findall(text))
    if rounds > flat:
        return "ROUND"
    if flat and not rounds:
        return "FLAT"
    return None
