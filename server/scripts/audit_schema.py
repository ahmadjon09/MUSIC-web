"""Check every SQL statement in ``src`` against the real PostgreSQL schema.

The application used to run on SQLite, where a misspelled column only failed at
runtime and a missing table only failed on the code path that touches it. Now
that PostgreSQL holds the data, the schema is the contract, and the database
itself is the best judge of whether a statement fits it.

This script starts a throwaway PostgreSQL, applies the migrations, and asks
PostgreSQL to prepare every statement the application runs. ``PREPARE`` parses
and analyses the query without executing it, so an unknown table, an unknown
column, a wrong function or a broken statement is reported here instead of in
production.

    python scripts/audit_schema.py
"""

from __future__ import annotations

import ast
import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / "src"


def literal(node: ast.AST, names: dict[str, str] | None = None) -> str | None:
    """Return the string value of a node, if it is one.

    ``names`` holds the module-level string constants, so an f-string that
    interpolates one of them (``f"{USER_SELECT} WHERE ..."``) resolves to the
    statement it really is.
    """
    names = names or {}
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        parts = []
        for value in node.values:
            if isinstance(value, ast.Constant) and isinstance(value.value, str):
                parts.append(value.value)
            elif isinstance(value, ast.FormattedValue):
                resolved = literal(value.value, names)
                if resolved is None:
                    return None
                parts.append(resolved)
            else:
                return None
        return "".join(parts)
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left = literal(node.left, names)
        right = literal(node.right, names)
        if left is None or right is None:
            return None
        return left + right
    if isinstance(node, ast.Name):
        return names.get(node.id)
    return None


def module_constants(tree: ast.Module) -> dict[str, str]:
    """The module-level string constants, so f-strings can be resolved."""
    names: dict[str, str] = {}
    for node in tree.body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1:
            continue
        target = node.targets[0]
        if not isinstance(target, ast.Name):
            continue
        value = literal(node.value, names)
        if value is not None:
            names[target.id] = value
    return names


def statements(path: pathlib.Path) -> list[str]:
    """Every SQL-looking string passed to ``.execute(...)`` in one file."""
    tree = ast.parse(path.read_text())
    names = module_constants(tree)
    found: list[str] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        func = node.func
        if not isinstance(func, ast.Attribute) or func.attr not in {"execute", "executemany"}:
            continue
        if not node.args:
            continue
        text = literal(node.args[0], names)
        if text and text.strip():
            found.append(text)
    return found


def to_server_placeholders(sql: str) -> str:
    """Turn ``%s`` (and any leftover ``?``) into PostgreSQL's ``$n``.

    Quoted text is left alone: a ``%s`` inside a string literal is a pattern,
    not a parameter.
    """
    out: list[str] = []
    index = 0
    count = 0
    quote: str | None = None
    i = 0
    while i < len(sql):
        char = sql[i]
        if quote:
            out.append(char)
            if char == quote:
                if i + 1 < len(sql) and sql[i + 1] == quote:
                    out.append(sql[i + 1])
                    i += 2
                    continue
                quote = None
            i += 1
            continue
        if char in "'\"":
            quote = char
            out.append(char)
            i += 1
            continue
        if sql.startswith("%s", i):
            count += 1
            out.append(f"${count}")
            i += 2
            continue
        if char == "?":
            count += 1
            out.append(f"${count}")
            i += 1
            continue
        out.append(char)
        i += 1
    return "".join(out)


def main() -> int:
    sys.path.insert(0, str(ROOT))
    import pgserver  # noqa: E402
    import psycopg  # noqa: E402

    from src.core.pg import Database  # noqa: E402

    with tempfile.TemporaryDirectory() as data_dir:
        server = pgserver.get_server(data_dir)
        try:
            server.psql("CREATE DATABASE auralis_audit;")
            dsn = server.get_uri("auralis_audit")
            Database(dsn).close()
            failures: list[str] = []
            checked = 0
            with psycopg.connect(dsn, autocommit=True) as conn:
                with conn.cursor() as cur:
                    for path in sorted(SRC.rglob("*.py")):
                        rel = path.relative_to(ROOT)
                        for sql in statements(path):
                            text = sql.strip()
                            if not text.lower().startswith(("select", "insert", "update", "delete", "with")):
                                continue
                            checked += 1
                            prepared = to_server_placeholders(text)
                            try:
                                cur.execute("PREPARE audit_stmt AS " + prepared)
                                cur.execute("DEALLOCATE audit_stmt")
                            except psycopg.Error as exc:
                                failures.append(
                                    f"{rel}: {str(exc).strip().splitlines()[0]}\n    {text[:160]}"
                                )
            print(f"checked {checked} statements against the migrated schema")
            for failure in failures:
                print("  " + failure)
            print(f"{len(failures)} problem(s)")
            return 1 if failures else 0
        finally:
            server.cleanup()


if __name__ == "__main__":
    raise SystemExit(main())
