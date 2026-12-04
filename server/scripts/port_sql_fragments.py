"""One-off: the SQL fragments the first pass could not see.

Those literals do not name a SQL verb — they are a ``WHERE`` clause, a
``VALUES`` list or a joined-on part of a bigger query — so the placeholder
swap has to be pointed at them by hand.
"""
from __future__ import annotations

import pathlib

#: file -> the lines whose ``?`` is a placeholder.
TARGETS: dict[str, tuple[int, ...]] = {
    "src/services/accounts.py": (306, 365, 393, 439, 460, 499, 519, 694, 799, 804),
    "src/services/admin.py": (23,),
    "src/services/catalog/directory.py": (200,),
    "src/services/dm.py": (145,),
    "src/services/feeds.py": (73,),
    "src/services/account_documents.py": (54,),
    "src/services/status_store.py": (207,),
}


def main() -> None:
    for name, line_numbers in TARGETS.items():
        path = pathlib.Path(name)
        lines = path.read_text(encoding="utf-8").splitlines(keepends=True)
        for number in line_numbers:
            index = number - 1
            if index >= len(lines):
                raise SystemExit(f"{name}:{number} is past the end of the file")
            if "?" not in lines[index]:
                raise SystemExit(f"{name}:{number} has no placeholder: {lines[index].strip()}")
            lines[index] = lines[index].replace("?", "%s")
        path.write_text("".join(lines), encoding="utf-8")
        print(f"{len(line_numbers):3d}  {name}")


if __name__ == "__main__":
    main()
