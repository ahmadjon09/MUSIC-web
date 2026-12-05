#!/usr/bin/env python3
"""Keep the root wrangler.jsonc pointed at the Next.js static export.

Cloudflare's Workers Builds read this file and run its `build.command` before the
deploy, then upload `assets.directory` as-is. The failure this guards against is a
"Next.js" project configuration that hands the build to OpenNext: this app sets
`output: 'export'`, so there is no `.next` server bundle and the OpenNext build
stops at `pages-manifest.json`. The site then 404s on every path.

Run it from anywhere:  python3 scripts/check_wrangler_config.py
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONFIG = ROOT / "wrangler.jsonc"
ASSETS_DIR = "client/dist/client"


def strip_comments(text: str) -> str:
    """Drop // and /* */ comments and trailing commas so json.loads accepts jsonc."""
    text = re.sub(r"/\*.*?\*/", "", text, flags=re.S)
    text = re.sub(r"(^|\s)//[^\n]*", r"\1", text)
    return re.sub(r",(\s*[}\]])", r"\1", text)


def main() -> int:
    if not CONFIG.exists():
        print(f"{CONFIG.name} is missing: Workers Builds has nothing to deploy.")
        return 1

    try:
        config = json.loads(strip_comments(CONFIG.read_text(encoding="utf-8")))
    except json.JSONDecodeError as error:
        print(f"{CONFIG.name} is not valid JSONC: {error}")
        return 1

    problems: list[str] = []

    if config.get("main"):
        problems.append(
            "`main` is set, so Cloudflare would deploy a Worker script. This app is a "
            "static export: keep only `assets` (no OpenNext, no functions)."
        )
    if (ROOT / "open-next.config.ts").exists():
        problems.append(
            "open-next.config.ts exists, so the project is configured for OpenNext. "
            "Delete it: `output: 'export'` never produces the server bundle OpenNext needs."
        )

    assets = config.get("assets") or {}
    directory = (assets.get("directory") or "").removeprefix("./").rstrip("/")
    if directory != ASSETS_DIR:
        problems.append(f"`assets.directory` must be `{ASSETS_DIR}` (found `{directory or 'nothing'}`).")
    if assets.get("not_found_handling") != "single-page-application":
        problems.append(
            "`assets.not_found_handling` must be `single-page-application`, or a direct hit "
            "on /track/:id answers 404 instead of the app shell."
        )

    command = ((config.get("build") or {}).get("command") or "").strip()
    if "npm run build" not in command:
        problems.append(
            "`build.command` must build the export, e.g. "
            f"`if [ -f client/package.json ]; then cd client; fi && npm ci && npm run build` "
            f"(found `{command or 'nothing'}`)."
        )
    if "opennext" in command.lower():
        problems.append("`build.command` runs OpenNext; run `npm run build` instead.")
    # A dashboard build whose root directory is `client` runs wrangler from there,
    # and then a bare `cd client` fails with "can't cd to client". The command has
    # to work from both directories.
    if re.search(r"^\s*cd\s+client\b", command):
        problems.append(
            "`build.command` starts with a bare `cd client`, which fails when a "
            "Cloudflare build starts inside `client`. Guard it: "
            "`if [ -f client/package.json ]; then cd client; fi && npm ci && npm run build`."
        )

    if problems:
        for problem in problems:
            print(f"- {problem}")
        return 1

    print(f"{CONFIG.name}: static assets only, {ASSETS_DIR} with SPA fallback.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
