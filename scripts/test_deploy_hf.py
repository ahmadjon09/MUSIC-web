"""Exercise deployment staging without contacting the remote service."""

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
GIT = shutil.which("git")


class DeployTests(unittest.TestCase):
    def test_snapshot_has_gradio_launcher_and_node_api_and_push_is_forced(self):
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            bin_dir = temp / "bin"
            bin_dir.mkdir()
            fake_git = bin_dir / "git"
            fake_git.write_text("""#!/usr/bin/env python3
import json, os, pathlib, shutil, subprocess, sys
args = sys.argv[1:]
if "push" in args:
    stage = pathlib.Path(args[args.index("-C") + 1])
    shutil.copytree(stage, os.environ["SNAPSHOT"])
    pathlib.Path(os.environ["PUSH_ARGS"]).write_text(json.dumps(args))
    sys.exit(0)
sys.exit(subprocess.call([os.environ["REAL_GIT"], *args]))
""")
            fake_git.chmod(0o700)
            env = {
                **os.environ,
                "PATH": f"{bin_dir}:{os.environ['PATH']}",
                "REAL_GIT": GIT,
                "HF_TOKEN": "test-token-not-a-real-secret",
                "HF_SPACE_ID": "example/test-space",
                "GITHUB_SHA": "test-revision",
                "SNAPSHOT": str(temp / "snapshot"),
                "PUSH_ARGS": str(temp / "push.json"),
            }
            result = subprocess.run(
                ["bash", str(ROOT / "scripts/deploy_hf.sh")],
                env=env,
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 0, result.stderr)
            stage = temp / "snapshot"
            self.assertEqual(
                {p.name for p in stage.iterdir()},
                {
                    ".git",
                    "src",
                    "client",
                    "package.json",
                    "package-lock.json",
                    "README.md",
                    ".dockerignore",
                    "app.py",
                    "audio_analysis.py",
                    "requirements.txt",
                    "packages.txt",
                },
            )
            self.assertTrue((stage / "client/src/pages/account.astro").is_file())
            self.assertTrue((stage / "client/src/pages/index.astro").is_file())
            self.assertFalse((stage / "client/.env").exists())
            self.assertFalse((stage / "client/node_modules").exists())
            self.assertIn("sdk: gradio", (stage / "README.md").read_text())
            self.assertIn("app_file: app.py", (stage / "README.md").read_text())
            self.assertIn('sdk_version: "6.31.0"', (stage / "README.md").read_text())
            self.assertFalse((stage / "Dockerfile").exists())
            self.assertIn("gradio==6.31.0", (stage / "requirements.txt").read_text())
            requirements = [
                line.split("#", 1)[0].strip()
                for line in (stage / "requirements.txt").read_text().splitlines()
            ]
            runtime_requirements = [
                line for line in requirements if re.match(r"(?i)^spaces\b", line)
            ]
            self.assertEqual(runtime_requirements, ["spaces"])
            args = json.loads((temp / "push.json").read_text())
            self.assertEqual(args[-4:], ["push", "--force", "origin", "HEAD:main"])
            config = (stage / ".git/config").read_text()
            self.assertIn("https://huggingface.co/spaces/example/test-space", config)
            self.assertNotIn(env["HF_TOKEN"], config + result.stdout + result.stderr)

    def test_missing_token_stops_before_deployment(self):
        env = {k: v for k, v in os.environ.items() if k != "HF_TOKEN"}
        result = subprocess.run(
            ["bash", str(ROOT / "scripts/deploy_hf.sh")],
            env=env,
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("HF_TOKEN", result.stderr)

    def test_invalid_space_stops_before_deployment(self):
        result = subprocess.run(
            ["bash", str(ROOT / "scripts/deploy_hf.sh")],
            env={**os.environ, "HF_TOKEN": "test", "HF_SPACE_ID": "../invalid"},
            capture_output=True,
            text=True,
        )
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Invalid Space ID", result.stderr)


if __name__ == "__main__":
    unittest.main()
