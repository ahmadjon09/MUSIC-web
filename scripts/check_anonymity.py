#!/usr/bin/env python3
"""Fail if the names of the services behind Auralis appear anywhere they must not.

Auralis presents itself as one self-contained product. The names of the catalogues,
the lyrics and artwork services, the fingerprinting service and the extractor library
behind it must not appear in the UI, the source, the comments, the docs, the metadata
or the API's response headers.

This script checks the repository. It reads every text file (tracked or not, so a file
that has not been `git add`ed yet cannot slip through), skipping dependencies and build
output. It finds nothing to complain about only if the tree is clean.

Two exceptions exist, and both are narrow and explained:

* the *package names* of the two libraries the server cannot work without: in
  `server/requirements*.txt` (that is how pip is told) and in `server/src/core/libraries.py`,
  the one module that imports them under neutral names. Nothing else may mention them,
  comments included.
* this script, which has to talk about what it checks. Its word list is stored
  base64-encoded so the list itself is not a mention.

Run it from anywhere:  python3 scripts/check_anonymity.py [--dist client/dist]
Pass `--dist` to also scan a build, which is what ships to browsers.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import subprocess
import sys
from pathlib import Path

# The list lives in one file, shared with the browser test, so the two cannot drift apart.
# It is encoded on purpose: see the module docstring.
NEEDLES = json.loads((Path(__file__).resolve().parent / "forbidden_terms.json").read_text(encoding="utf-8"))["encoded"]
TERMS = [base64.b64decode(n).decode() for n in NEEDLES]
PATTERN = re.compile("|".join(re.escape(t) for t in TERMS), re.IGNORECASE)

SKIP_DIRS = {".git", "node_modules", ".venv", "venv", "__pycache__", ".mypy_cache", ".ruff_cache", ".pytest_cache", ".wrangler", "dist", "dev-dist", "coverage", ".astro", ".next", "out", ".cache", "gradio_cached_examples"}
SKIP_SUFFIXES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".ttf", ".mp3", ".wav", ".pdf", ".lock", ".pyc", ".db", ".sqlite", ".br", ".gz", ".zip"}
SKIP_FILES = {"package-lock.json"}
MAX_BYTES = 2_000_000

# (path suffix, regex a matching *line* must satisfy to be allowed)
ALLOWED_LINES: list[tuple[str, re.Pattern[str]]] = [
    ("server/requirements.txt", re.compile(r"^\s*(yt-dlp|shazamio)\b", re.I)),
    ("server/requirements-dev.txt", re.compile(r"^\s*(yt-dlp|shazamio)\b", re.I)),
]
# Files that may name the functional libraries (and nothing else).
LIBRARY_FILES = {"server/src/core/libraries.py"}
LIBRARY_WORDS = re.compile(r"yt[-_]dlp|shazam", re.IGNORECASE)
SELF = "scripts/check_anonymity.py"


def repo_root() -> Path:
    here = Path(__file__).resolve().parent.parent
    try:
        top = subprocess.run(["git", "rev-parse", "--show-toplevel"], cwd=here, capture_output=True, text=True, check=True).stdout.strip()
        return Path(top)
    except Exception:  # noqa: BLE001 - not a git checkout (a source archive): use the layout
        return here


def candidate_files(root: Path, extra: list[Path]) -> list[Path]:
    files: list[Path] = []
    for base in [root, *extra]:
        for dirpath, dirnames, filenames in os.walk(base):
            current = Path(dirpath)
            is_extra = any(current == e or e in current.parents for e in extra)
            dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS or (is_extra and d == "dist")]
            for name in filenames:
                path = current / name
                if path.suffix.lower() in SKIP_SUFFIXES or name in SKIP_FILES:
                    continue
                files.append(path)
    return files


def is_text(path: Path) -> bool:
    try:
        with open(path, "rb") as handle:
            chunk = handle.read(4096)
        return b"\0" not in chunk
    except OSError:
        return False


def scan(path: Path, root: Path) -> list[str]:
    rel = path.resolve().relative_to(root.resolve()).as_posix() if root.resolve() in path.resolve().parents else path.as_posix()
    if path.stat().st_size > MAX_BYTES or not is_text(path):
        return []
    out: list[str] = []
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    if rel == SELF:
        return []
    for number, line in enumerate(lines, 1):
        match = PATTERN.search(line)
        if not match:
            continue
        if rel in LIBRARY_FILES and not PATTERN.search(LIBRARY_WORDS.sub("", line)):
            continue  # a library name in the one module that owns them, and no other service name beside it
        if any(rel.endswith(suffix) and pattern.match(line) for suffix, pattern in ALLOWED_LINES):
            continue
        out.append(f"{rel}:{number}: {line.strip()[:140]}")
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dist", action="append", default=[], help="a build output folder to scan as well")
    args = parser.parse_args()
    root = repo_root()
    extra = [Path(d).resolve() for d in args.dist if Path(d).exists()]
    problems: list[str] = []
    files = candidate_files(root, extra)
    for path in files:
        problems.extend(scan(path, root))
    if problems:
        print(f"{len(problems)} mention(s) of a service name that must stay out of the product:\n")
        print("\n".join(problems[:200]))
        if len(problems) > 200:
            print(f"… and {len(problems) - 200} more")
        return 1
    print(f"clean: {len(files)} files checked, no service names.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
