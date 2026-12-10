from __future__ import annotations

import json
import re
from typing import Annotated, Any, Literal, Optional, Union
from pydantic import BaseModel, ConfigDict, Field, model_validator

MAX_EXPANDED_ROWS = 2000
MAX_SECTIONS = 200
MAX_ROWS_PER_REPEAT = 100
MAX_STEPS_PER_ROW = 100

StitchLiteral = Literal["knit", "purl", "yo", "k2tog", "ssk", "m1", "slip", "bind_off"]
ModeLiteral = Literal["FLAT", "ROUND"]

LOOPS_CONSUMED: dict[str, int] = {
    "knit": 1,
    "purl": 1,
    "slip": 1,
    "bind_off": 1,
    "k2tog": 2,
    "ssk": 2,
    "yo": 0,
    "m1": 0,
}

LOOPS_PRODUCED: dict[str, int] = {
    "knit": 1,
    "purl": 1,
    "slip": 1,
    "bind_off": 0,
    "k2tog": 1,
    "ssk": 1,
    "yo": 1,
    "m1": 1,
}


class LeafStitch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stitch: StitchLiteral
    count: int = Field(ge=1, le=5000)
    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class StitchStep(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["stitch"]
    stitch: StitchLiteral
    count: int = Field(ge=1, le=5000)
    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class RepeatStep(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["repeat"]
    times: int = Field(ge=1, le=500)
    steps: list[LeafStitch] = Field(min_length=1, max_length=MAX_STEPS_PER_ROW)


RowStep = Annotated[Union[StitchStep, RepeatStep], Field(discriminator="kind")]


class RowDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    steps: list[RowStep] = Field(min_length=1, max_length=MAX_STEPS_PER_ROW)


class RowSection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["row"]
    steps: list[RowStep] = Field(min_length=1, max_length=MAX_STEPS_PER_ROW)


class RepeatRowsSection(BaseModel):
    model_config = ConfigDict(extra="forbid")
    kind: Literal["repeat_rows"]
    times: int = Field(ge=1, le=500)
    rows: list[RowDefinition] = Field(min_length=1, max_length=MAX_ROWS_PER_REPEAT)


PatternSection = Annotated[Union[RowSection, RepeatRowsSection], Field(discriminator="kind")]


class KnittingPattern(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: Optional[str] = Field(default=None, max_length=200)
    cast_on: int = Field(ge=1, le=5000)
    mode: ModeLiteral
    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    sections: list[PatternSection] = Field(min_length=1, max_length=MAX_SECTIONS)

    @model_validator(mode="after")
    def _cap_expanded_rows(self) -> "KnittingPattern":
        total = 0
        for sec in self.sections:
            if isinstance(sec, RepeatRowsSection):
                total += sec.times * len(sec.rows)
            else:
                total += 1
            if total > MAX_EXPANDED_ROWS:
                raise ValueError(f"Pattern expands to more than {MAX_EXPANDED_ROWS} rows")
        return self


def _row_stats(steps: list[RowStep]) -> tuple[int, int]:
    consumed = 0
    produced = 0
    first_stitch = True
    for step in steps:
        if isinstance(step, RepeatStep):
            one_c = 0
            one_p = 0
            first_extra = 0
            for idx, leaf in enumerate(step.steps):
                c = LOOPS_CONSUMED[leaf.stitch]
                p = LOOPS_PRODUCED[leaf.stitch]
                one_c += leaf.count * c
                one_p += leaf.count * p
                if idx == 0 and first_stitch and leaf.stitch == "yo":
                    first_extra = 1 - c
            consumed += one_c * step.times + first_extra
            produced += one_p * step.times
            first_stitch = False
        else:
            c = LOOPS_CONSUMED[step.stitch]
            p = LOOPS_PRODUCED[step.stitch]
            if first_stitch and step.stitch == "yo":
                consumed += 1 + (step.count - 1) * c
            else:
                consumed += step.count * c
            produced += step.count * p
            first_stitch = False
    return consumed, produced


def _expand_rows(pattern: KnittingPattern) -> list[tuple[int, int]]:
    rows: list[tuple[int, int]] = []
    for section in pattern.sections:
        if isinstance(section, RepeatRowsSection):
            cached = [_row_stats(row.steps) for row in section.rows]
            for _ in range(section.times):
                rows.extend(cached)
        else:
            rows.append(_row_stats(section.steps))
    return rows


def check_pattern_math(pattern: KnittingPattern) -> list[str]:
    issues: list[str] = []
    live = pattern.cast_on
    for idx, (consumed, produced) in enumerate(_expand_rows(pattern), start=1):
        if consumed != live:
            issues.append(f"Row {idx} works {consumed} loops, but {live} are on the needle")
        live = produced
    return issues


def repair_cast_on(pattern: KnittingPattern) -> tuple[KnittingPattern, Optional[str]]:
    rows = _expand_rows(pattern)
    if not rows:
        return pattern, None
    first_consumed = rows[0][0]
    if first_consumed >= 1 and first_consumed != pattern.cast_on:
        before_issues = len(check_pattern_math(pattern))
        candidate = pattern.model_copy(update={"cast_on": first_consumed})
        after_issues = len(check_pattern_math(candidate))
        if after_issues < before_issues:
            return candidate, f"Adjusted cast_on {pattern.cast_on} -> {first_consumed} to match Row 1"
    return pattern, None


def _rule_name(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9-]", "-", name).lower()


def _digit_range(low: str, high: str) -> list[str]:
    """GBNF alternatives matching every digit string of equal length in [low, high]."""
    if len(low) == 1:
        return [f"[{low}-{high}]"]
    if low[0] == high[0]:
        return [f'"{low[0]}" {alt}' for alt in _digit_range(low[1:], high[1:])]
    rest = len(low) - 1
    alts = [f'"{low[0]}" {alt}' for alt in _digit_range(low[1:], "9" * rest)]
    if int(high[0]) - int(low[0]) > 1:
        alts.append(f"[{int(low[0]) + 1}-{int(high[0]) - 1}] [0-9]{{{rest}}}")
    alts += [f'"{high[0]}" {alt}' for alt in _digit_range("0" * rest, high[1:])]
    return alts


def gbnf_int_range(lo: int, hi: int) -> str:
    """GBNF expression for integers in [lo, hi] (0 <= lo <= hi), without leading zeros."""
    alts: list[str] = []
    for digits in range(len(str(lo)), len(str(hi)) + 1):
        first = max(lo, 10 ** (digits - 1) if digits > 1 else 0)
        last = min(hi, 10**digits - 1)
        alts += _digit_range(str(first), str(last))
    return " | ".join(alts)


def _gbnf_str(value: str) -> str:
    escaped = json.dumps(value)
    return json.dumps(escaped)


def pydantic_to_gbnf(model: type[BaseModel]) -> str:
    schema = model.model_json_schema()
    defs = schema.get("$defs", {})
    rules: dict[str, str] = {}

    def resolve(node: dict[str, Any]) -> dict[str, Any]:
        if "$ref" in node:
            ref_name = node["$ref"].split("/")[-1]
            return defs[ref_name]
        return node

    def compile_node(node: dict[str, Any], hint: str) -> str:
        if "$ref" in node:
            ref_name = _rule_name(node["$ref"].split("/")[-1])
            if ref_name not in rules:
                rules[ref_name] = ""
                rules[ref_name] = compile_node(resolve(node), ref_name)
            return ref_name

        if "const" in node:
            return _gbnf_str(str(node["const"]))

        if "enum" in node:
            return "(" + " | ".join(_gbnf_str(str(v)) for v in node["enum"]) + ")"

        if "oneOf" in node or "anyOf" in node:
            variants = node.get("oneOf") or node.get("anyOf") or []
            non_null = [v for v in variants if v.get("type") != "null"]
            has_null = len(non_null) < len(variants)
            parts = [compile_node(v, f"{hint}-{i}") for i, v in enumerate(non_null)]
            if has_null:
                parts.append('"null"')
            return "(" + " | ".join(parts) + ")" if len(parts) > 1 else parts[0]

        kind = node.get("type")
        if kind == "integer":
            lo, hi = node.get("minimum"), node.get("maximum")
            if lo is not None and hi is not None and 0 <= lo <= hi:
                rule = f"int-{lo}-{hi}"
                rules.setdefault(rule, gbnf_int_range(int(lo), int(hi)))
                return rule
            return "posint" if (lo or 0) >= 1 else "integer"
        if kind == "number":
            return "number"
        if kind == "string":
            if node.get("pattern") == r"^#[0-9a-fA-F]{6}$":
                return "hexcolor"
            return "string"
        if kind == "array":
            item_rule = compile_node(node["items"], f"{hint}-item")
            min_items = node.get("minItems", 0)
            extra = max(0, node.get("maxItems", 49) - max(min_items, 1))
            if min_items >= 1:
                return f'"[" ws {item_rule} ( "," ws {item_rule} ){{0,{extra}}} ws "]"'
            return f'"[" ws ( {item_rule} ( "," ws {item_rule} ){{0,{extra}}} )? ws "]"'
        if kind == "object":
            props = node.get("properties", {})
            required = set(node.get("required", []))
            keys = list(props.keys())
            req_keys = [k for k in keys if k in required]
            opt_keys = [k for k in keys if k not in required]
            ordered = req_keys + opt_keys
            seq: list[str] = ['"{" ws']
            for idx, key in enumerate(ordered):
                prop = props[key]
                if key not in required and "anyOf" in prop:
                    non_null = [v for v in prop["anyOf"] if v.get("type") != "null"]
                    val_rule = compile_node(non_null[0] if len(non_null) == 1 else {"anyOf": non_null}, f"{hint}-{key}")
                else:
                    val_rule = compile_node(prop, f"{hint}-{key}")
                pair = f'{_gbnf_str(key)} ws ":" ws {val_rule}'
                if key in required:
                    prefix = '"," ws ' if idx > 0 else ""
                    seq.append(f"{prefix}{pair}")
                else:
                    seq.append(f'( "," ws {pair} )?')
            seq.append('ws "}"')
            return " ".join(seq)
        return "string"

    root_expr = compile_node(schema, "root")
    lines = [f"root ::= {root_expr}"]
    for name, expr in rules.items():
        lines.append(f"{name} ::= {expr}")
    lines.extend(
        [
            "posint ::= [1-9] [0-9]{0,3}",
            'integer ::= "-"? [0-9]+',
            'number ::= [0-9]{1,4} ( "." [0-9]{1,2} )?',
            "hex ::= [0-9a-fA-F]",
            r'hexcolor ::= "\"#" hex hex hex hex hex hex "\""',
            r'string ::= "\"" ( [^"\\] | "\\" ["\\/bfnrt] )* "\""',
            'ws ::= " "? ',
        ]
    )
    return "\n".join(lines)


def build_gbnf_grammar(model: type[BaseModel] = KnittingPattern) -> tuple[str, str]:
    return pydantic_to_gbnf(model), "pydantic-literal-gbnf"
