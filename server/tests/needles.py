"""The names that must never reach a listener, kept encoded so this repository's own
tests do not contain them.

The list is one file, ``scripts/forbidden_terms.json``, shared with the repository
scanner (``scripts/check_anonymity.py``) and the browser test, so the three can never
disagree about what counts.
"""

from __future__ import annotations

import base64
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
TERMS_FILE = REPO / "scripts" / "forbidden_terms.json"

#: Decoded at import time, never written out.
NAMES: tuple[str, ...] = tuple(
    base64.b64decode(item).decode() for item in json.loads(TERMS_FILE.read_text(encoding="utf-8"))["encoded"]
)
