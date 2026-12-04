"""One-off: rewrite the SQL literals in the server for PostgreSQL.

Every query that reaches the database is a string literal somewhere in the
source. This finds those literals (by their SQL verb) and swaps the ``?``
placeholders for ``%s``. The dialect oddities (``INSERT OR IGNORE``,
``MAX(a, b)`` in an UPDATE, a bare ``WHERE`` fragment) are fixed by hand
afterwards.
"""
from __future__ import annotations

import io
import pathlib
import re
import sys
import tokenize

#: A literal is a query when it names a SQL verb.
SQL = re.compile(r"\b(SELECT|INSERT|UPDATE|DELETE)\b", re.IGNORECASE)


def rewrite(path: pathlib.Path) -> int:
    source = path.read_text(encoding="utf-8")
    tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    patches: list[tuple[int, int, str]] = []
    lines = source.splitlines(keepends=True)
    offsets: list[int] = []
    total = 0
    for line in lines:
        offsets.append(total)
        total += len(line)

    for token in tokens:
        if token.type != tokenize.STRING or "?" not in token.string:
            continue
        if not SQL.search(token.string):
            continue
        begin = offsets[token.start[0] - 1] + token.start[1]
        finish = offsets[token.end[0] - 1] + token.end[1]
        patches.append((begin, finish, token.string.replace("?", "%s")))

    if not patches:
        return 0
    text = source
    for begin, finish, new in sorted(patches, reverse=True):
        text = text[:begin] + new + text[finish:]
    path.write_text(text, encoding="utf-8")
    return len(patches)


def main() -> None:
    count_all = 0
    for path in sorted(pathlib.Path("src").rglob("*.py")):
        count = rewrite(path)
        if count:
            print(f"{count:3d}  {path}")
            count_all += count
    print(f"{count_all} literals rewritten")


if __name__ == "__main__":
    sys.exit(main())
