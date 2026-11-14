"""CPU checks for the Gradio launcher; CUDA allocation is a separate Space test."""

import ast
import importlib.util
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import urllib.request
import wave

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "deploy/huggingface"
sys.path.insert(0, str(TEMPLATE))
import app as launcher
from audio_analysis import prepare_audio, spectrum


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class SpectrumTests(unittest.TestCase):
    def test_tone(self):
        rate = 44100
        audio = (np.sin(2 * np.pi * 440 * np.arange(rate) / rate) * 16000).astype(
            np.int16
        )
        result = spectrum((rate, audio))
        self.assertLess(abs(result["spectral_centroid_hz"] - 440), 2)
        self.assertLess(abs(result["peak_frequency_hz"] - 440), 25)
        self.assertEqual(result["accelerator"], "CPU")

    def test_silence_is_finite(self):
        result = spectrum((16000, np.zeros(8000, dtype=np.float32)))
        self.assertEqual(result["peak_frequency_hz"], 0)
        json.dumps(result, allow_nan=False)

    def test_limits_and_invalid_samples(self):
        rate, audio = prepare_audio((8000, np.zeros((8000 * 40, 2), dtype=np.int16)))
        self.assertEqual(len(audio), 8000 * 30)
        for invalid in [
            None,
            (1, np.zeros(10)),
            (16000, np.array([np.nan])),
            (16000, np.array([])),
        ]:
            with self.assertRaises(ValueError):
                prepare_audio(invalid)

    def test_gpu_failure_never_silently_falls_back(self):
        class Cuda:
            @staticmethod
            def is_available():
                return False

        class Torch:
            cuda = Cuda()

        with patch.dict(sys.modules, {"torch": Torch()}):
            with self.assertRaisesRegex(RuntimeError, "accelerator"):
                spectrum((8000, np.ones(4000)), use_cuda=True)


class LauncherTests(unittest.TestCase):
    def test_gpu_callback_is_directly_registered_on_discoverable_demo(self):
        # CPU cannot allocate ZeroGPU. Check the registration contract separately
        # from the CPU numerical test, including Gradio hot-reload discovery.
        import runpy

        namespace = runpy.run_path(
            str(TEMPLATE / "app.py"), run_name="registration_test"
        )
        demo = namespace["demo"]
        callback = namespace["analyze_excerpt"]
        self.assertTrue(any(fn.fn is callback for fn in demo.fns.values()))
        tree = ast.parse((TEMPLATE / "app.py").read_text())
        fn = next(
            n
            for n in tree.body
            if isinstance(n, ast.FunctionDef) and n.name == "analyze_excerpt"
        )
        self.assertTrue(
            any(
                isinstance(d, ast.Call)
                and isinstance(d.func, ast.Attribute)
                and isinstance(d.func.value, ast.Name)
                and d.func.value.id == "spaces"
                and d.func.attr == "GPU"
                for d in fn.decorator_list
            )
        )
        demo.close()

    def test_child_environment_keeps_catalog_key_but_not_deployment_token(self):
        with patch.dict(
            os.environ,
            {
                "HF_TOKEN": "deploy-secret",
                "PROVIDER_BETA_TOKEN": "catalog-secret",
                "NODE_OPTIONS": "untrusted",
                "LD_PRELOAD": "hook",
            },
        ):
            env = launcher.child_env(1234, 1235)
            self.assertNotIn("HF_TOKEN", env)
            self.assertNotIn("NODE_OPTIONS", env)
            self.assertNotIn("LD_PRELOAD", env)
            self.assertEqual(env["PROVIDER_BETA_TOKEN"], "catalog-secret")
            self.assertEqual(env["GRADIO_INTERNAL_ORIGIN"], "http://127.0.0.1:1235")
            self.assertEqual(env["PORT"], "1234")

    def test_child_shutdown(self):
        child = subprocess.Popen([sys.executable, "-c", "import time;time.sleep(30)"])
        launcher.stop_api(child)
        self.assertIsNotNone(child.poll())

    def test_install_uses_lock_stamp_and_scrubs_credentials(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "package-lock.json").write_text('{"lockfileVersion":3}')

            def installed(*args, **kwargs):
                self.assertNotIn("HF_TOKEN", kwargs["env"])
                (root / "node_modules").mkdir(exist_ok=True)

            with patch.object(
                launcher.subprocess, "check_output", return_value="v24.19.0\n"
            ), patch.object(launcher.subprocess, "run", side_effect=installed) as run:
                launcher.install_api(root, "node", "npm")
                launcher.install_api(root, "node", "npm")
                self.assertEqual(run.call_count, 1)
                (root / "package-lock.json").write_text('{"lockfileVersion":4}')
                launcher.install_api(root, "node", "npm")
                self.assertEqual(run.call_count, 2)

    def test_real_launcher_upload_queue_analysis_and_shutdown(self):
        from gradio_client import Client, handle_file

        port, studio_port = free_port(), free_port()
        while studio_port == port:
            studio_port = free_port()
        env = {
            **os.environ,
            "PORT": str(port),
            "AURALIS_STUDIO_PORT": str(studio_port),
            "AURALIS_API_ROOT": str(ROOT / "backend"),
            "AURALIS_CLIENT_ROOT": str(ROOT / "client"),
            "SPACE_HOST": "",
            "SPACES_ZERO_GPU": "false",
            "GRADIO_ANALYTICS_ENABLED": "false",
        }
        with tempfile.TemporaryDirectory() as folder:
            env["DATABASE_PATH"] = str(Path(folder) / "test.sqlite")
            with tempfile.TemporaryFile(mode="w+") as log:
                process = subprocess.Popen(
                    [sys.executable, str(TEMPLATE / "app.py")],
                    env=env,
                    stdout=log,
                    stderr=log,
                )
                try:
                    launcher.wait_api(process, port)
                    # Client construction can precede the Gradio launch by a few seconds.
                    import time

                    deadline = time.monotonic() + 30
                    while True:
                        try:
                            with urllib.request.urlopen(
                                f"http://127.0.0.1:{port}/studio/config", timeout=2
                            ) as response:
                                config = json.load(response)
                            break
                        except OSError:
                            if (
                                process.poll() is not None
                                or time.monotonic() > deadline
                            ):
                                log.seek(0)
                                self.fail(log.read())
                            time.sleep(0.2)
                    self.assertIn(f":{port}/studio", config["root"])
                    self.assertNotIn(f":{studio_port}", config["root"])
                    with urllib.request.urlopen(
                        f"http://127.0.0.1:{port}/account", timeout=5
                    ) as page:
                        self.assertIn("Your listening space", page.read().decode())
                    tone = Path(folder) / "tone.wav"
                    samples = (
                        np.sin(2 * np.pi * 440 * np.arange(16000) / 16000) * 12000
                    ).astype("<i2")
                    with wave.open(str(tone), "wb") as output:
                        output.setnchannels(1)
                        output.setsampwidth(2)
                        output.setframerate(16000)
                        output.writeframes(samples.tobytes())
                    client = Client(f"http://127.0.0.1:{port}/studio/", verbose=False)
                    result = client.predict(
                        handle_file(str(tone)), api_name="/analyze_audio"
                    )
                    self.assertEqual(result["accelerator"], "CPU")
                    self.assertLess(abs(result["spectral_centroid_hz"] - 440), 3)
                finally:
                    process.send_signal(signal.SIGTERM)
                    try:
                        process.wait(timeout=20)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait(timeout=5)
                self.assertEqual(process.returncode, 0)
                with self.assertRaises(OSError):
                    urllib.request.urlopen(
                        f"http://127.0.0.1:{port}/api/v1/healthz", timeout=1
                    )


if __name__ == "__main__":
    unittest.main()
