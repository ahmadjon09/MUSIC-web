"""The scanner that keeps the product anonymous has to be shown to work.

A scanner that has never been seen to fail proves nothing, so these tests plant each
way a name can slip in and check it is caught, check the two narrow exceptions stay
narrow, and check the real repository is clean.
"""

from __future__ import annotations

import base64
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from .needles import NAMES, REPO, TERMS_FILE

SCRIPT = REPO / "scripts" / "check_anonymity.py"
# NAMES[0] is the catalogue provider. The extractor library is functional (it is imported and
# listed in requirements), so it may appear in exactly two files: built here at runtime, because
# this file may not spell it out either.
BRAND = NAMES[0]
EXTRACTOR_LIB = base64.b64decode("eXRfZGxw").decode()


def run(root: Path) -> subprocess.CompletedProcess[str]:
    return subprocess.run([sys.executable, str(root / "scripts" / "check_anonymity.py")], capture_output=True, text=True, cwd=root)


@pytest.fixture
def tree(tmp_path: Path) -> Path:
    """A throwaway repository holding only the scanner and a few innocent files."""
    (tmp_path / "scripts").mkdir()
    shutil.copy(SCRIPT, tmp_path / "scripts" / SCRIPT.name)
    shutil.copy(TERMS_FILE, tmp_path / "scripts" / TERMS_FILE.name)
    for rel, text in {
        "README.md": "A music player.\n",
        "server/requirements.txt": f"fastapi\n{EXTRACTOR_LIB.replace('_', '-')}>=2024\n",
        "server/src/core/libraries.py": f"import {EXTRACTOR_LIB}\n",
        "client/src/app.ts": "export const name = 'Auralis';\n",
    }.items():
        path = tmp_path / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
    return tmp_path


def plant(root: Path, rel: str, text: str) -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)


def test_the_real_repository_is_clean() -> None:
    result = run(REPO)
    assert result.returncode == 0, result.stdout
    assert result.stdout.startswith("clean:")


def test_an_innocent_tree_passes_including_the_two_allowed_exceptions(tree: Path) -> None:
    result = run(tree)
    assert result.returncode == 0, result.stdout


@pytest.mark.parametrize(
    "rel,template",
    [
        ("notes/guide.md", "Tracks come from {n} directly.\n"),
        ("client/src/note.ts", "// fetched via {n}\n"),
        ("client/public/manifest.webmanifest", '{{"description": "{n} player"}}\n'),
        ("notes/link.md", "see api.{n}.com/tracks\n"),
        ("server/src/api/routes.py", 'DETAIL = "{n} refused the request"\n'),
        (".github/workflows/ci.yml", "      - run: echo {n}\n"),
        ("client/index.html", '<meta name="description" content="{n}">\n'),
    ],
)
def test_it_catches_a_name_in_any_kind_of_file_and_in_any_case(tree: Path, rel: str, template: str) -> None:
    for casing in (str.lower, str.upper, str.capitalize):
        plant(tree, rel, template.format(n=casing(BRAND)))
        result = run(tree)
        assert result.returncode == 1, f"{casing.__name__}: {result.stdout}"
        assert rel in result.stdout


def test_a_library_name_is_allowed_only_in_its_one_module_and_the_requirements(tree: Path) -> None:
    plant(tree, "server/src/services/audio.py", f"import {EXTRACTOR_LIB}\n")
    result = run(tree)
    assert result.returncode == 1 and "server/src/services/audio.py" in result.stdout


def test_a_library_name_in_its_module_does_not_excuse_a_provider_name_beside_it(tree: Path) -> None:
    plant(tree, "server/src/core/libraries.py", f"import {EXTRACTOR_LIB}  # reads {BRAND}\n")
    result = run(tree)
    assert result.returncode == 1 and "libraries.py" in result.stdout


def test_a_requirements_line_may_name_a_library_but_not_anything_else(tree: Path) -> None:
    plant(tree, "server/requirements.txt", f"fastapi\n# for {BRAND}\n")
    assert run(tree).returncode == 1


def test_files_that_git_does_not_track_yet_are_scanned_too(tree: Path) -> None:
    # The first version of the check went through `git ls-files`, so a file nobody had
    # `git add`ed was invisible to it. That is exactly the file about to be committed.
    if shutil.which("git") is None:
        pytest.skip("git not available")
    subprocess.run(["git", "init", "-q"], cwd=tree, check=True)
    subprocess.run(["git", "add", "-A"], cwd=tree, check=True)
    plant(tree, "notes/new-untracked.md", f"{BRAND}\n")
    result = run(tree)
    assert result.returncode == 1 and "new-untracked.md" in result.stdout


def test_build_output_is_scanned_when_asked(tree: Path) -> None:
    plant(tree, "client/dist/assets/app.js", f'const s="{BRAND}";\n')
    assert run(tree).returncode == 0  # dist is ignored by default: it is not source
    result = subprocess.run(
        [sys.executable, str(tree / "scripts" / SCRIPT.name), "--dist", str(tree / "client" / "dist")],
        capture_output=True, text=True, cwd=tree,
    )
    assert result.returncode == 1 and "app.js" in result.stdout


def test_the_shared_list_is_encoded_so_it_is_not_a_mention_itself() -> None:
    raw = TERMS_FILE.read_text(encoding="utf-8").lower()
    assert all(name.lower() not in raw for name in NAMES)
    assert len(NAMES) >= 10
