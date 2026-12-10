"""Unit tests for the knitting domain schema, draft compiler, and stateful tools."""

from __future__ import annotations

import json
import unittest
from pathlib import Path

from app.domain.knitting.draft import DraftPattern, compile_draft
from app.domain.knitting.schema import KnittingPattern, check_pattern_math
from app.domain.knitting.tools import execute_tool
from app.sessions.base import SessionRecord

FIXTURES = Path(__file__).resolve().parent / "fixtures"


class KnittingDomainTests(unittest.TestCase):
    def test_sock_draft_fixture_compiles_with_zero_math_issues(self) -> None:
        raw = json.loads((FIXTURES / "sock_draft.json").read_text("utf-8"))
        draft = DraftPattern.model_validate(raw)
        pattern, notes = compile_draft(draft)
        self.assertEqual(pattern.cast_on, 64)
        self.assertEqual(pattern.mode, "ROUND")
        self.assertEqual(check_pattern_math(pattern), [])
        self.assertTrue(any("Skipped" in n for n in notes))

    def test_stateful_tools_mutate_session_record_cleanly(self) -> None:
        session = SessionRecord()
        res, action = execute_tool(session, "load_sample", {"name": "Garter Rib Scarf"})
        self.assertTrue(res["ok"])
        self.assertEqual(action["type"], "set_pattern")
        self.assertIsInstance(session.pattern, KnittingPattern)

        res2, action2 = execute_tool(session, "set_color", {"color": "blue", "row": 2})
        self.assertTrue(res2["ok"])
        self.assertEqual(action2["type"], "set_color")
        self.assertEqual(check_pattern_math(session.pattern), [])

        res3, action3 = execute_tool(session, "add_row", {"stitch": "purl", "repeat": 2, "position": "start"})
        self.assertTrue(res3["ok"])
        self.assertEqual(action3["type"], "add_row")
        self.assertEqual(check_pattern_math(session.pattern), [])


if __name__ == "__main__":
    unittest.main()
