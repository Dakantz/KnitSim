"""Knitting guide polisher service using server-configured polish model(s)."""

from __future__ import annotations

from app.services.llm.client import LlmClient, UpstreamLlmError
from app.services.llm.prompts import POLISH_GUIDE_PROMPT


async def polish_guide(client: LlmClient, title: str, guide: str, language: str) -> str:
    lang_instruction = (
        "Write the entire output in natural German using standard German knitting terminology "
        "(e.g. Anschlag, Reihe/Runde, rechts, links, Umschlag, abketten)."
        if language.lower().startswith("de")
        else "Write the entire output in natural English using standard English knitting terminology."
    )
    choice = await client.complete(
        "polish",
        [
            {"role": "system", "content": f"{POLISH_GUIDE_PROMPT}\n- {lang_instruction}"},
            {
                "role": "user",
                "content": f"<pattern_title>{title}</pattern_title>\n<pattern_guide>\n{guide}\n</pattern_guide>",
            },
        ],
        temperature=0.2,
        max_tokens=2048,
    )
    content = (choice.get("message") or {}).get("content")
    if not isinstance(content, str) or not content.strip():
        raise UpstreamLlmError("Upstream returned no message content")
    return content.strip()
