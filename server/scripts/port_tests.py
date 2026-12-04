"""One-off: give the tests that build their own database the shared ``db`` fixture.

The suite used to build an in-memory SQLite file per test. It now uses one
PostgreSQL database, emptied between cases, so every helper that used to make
its own database takes the fixture instead.
"""
from __future__ import annotations

import ast
import pathlib

HELPERS = {"service", "make_catalog", "make_store"}


def wants_db(node: ast.AST) -> bool:
    for child in ast.walk(node):
        if isinstance(child, ast.Call) and isinstance(child.func, ast.Name) and child.func.id in HELPERS:
            return True
    return False


def main() -> None:
    for path in sorted(pathlib.Path("tests").glob("test_*.py")):
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source)
        lines = source.splitlines(keepends=True)
        offsets: list[int] = []
        total = 0
        for line in lines:
            offsets.append(total)
            total += len(line)

        patches: list[tuple[int, str]] = []
        calls: list[tuple[int, int, str]] = []
        for node in ast.walk(tree):
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and wants_db(node):
                args = node.args
                names = [a.arg for a in args.args]
                if "db" in names:
                    continue
                if args.args:
                    last = args.args[-1]
                    position = offsets[last.end_lineno - 1] + last.end_col_offset
                    patches.append((position, ", db"))
                else:
                    # ``def test_x():`` — put the fixture right after the bracket.
                    head = lines[node.lineno - 1]
                    bracket = head.index("(", node.col_offset)
                    position = offsets[node.lineno - 1] + bracket + 1
                    patches.append((position, "db"))
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id in HELPERS:
                if node.args:
                    continue
                position = offsets[node.lineno - 1] + node.col_offset + len(node.func.id) + 1
                calls.append((position, "db"))

        if not patches and not calls:
            continue
        text = source
        for position, insert in sorted(patches + calls, reverse=True):
            text = text[:position] + insert + text[position:]
        path.write_text(text, encoding="utf-8")
        print(f"{len(patches):3d} signatures, {len(calls):3d} calls  {path}")


if __name__ == "__main__":
    main()
