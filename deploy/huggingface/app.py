"""Gradio SDK entrypoint with a supervised Node API on the public port."""

from __future__ import annotations

import hashlib
import os
from pathlib import Path
import signal
import subprocess
import threading
import time
import urllib.error
import urllib.request

# Use the SDK decorator directly, before importing Gradio or CUDA libraries.
# Outside ZeroGPU the SDK itself leaves the function unchanged.
import spaces

ZERO_GPU = os.environ.get("SPACES_ZERO_GPU", "").lower() in {"1", "true", "t"}

from audio_analysis import spectrum

ROOT = Path(__file__).resolve().parent


@spaces.GPU(duration=20)
def analyze_excerpt(audio):
    import gradio as gr

    if audio is None:
        raise gr.Error("Choose an audio file first")
    try:
        return spectrum(audio, use_cuda=ZERO_GPU)
    except gr.Error:
        raise
    except Exception:
        raise gr.Error("Audio analysis is temporarily unavailable") from None


def node_tools():
    import nodejs_wheel

    base = Path(nodejs_wheel.__file__).parent
    node = base / "bin" / "node"
    npm = base / "lib" / "node_modules" / "npm" / "bin" / "npm-cli.js"
    if not node.is_file() or not npm.is_file():
        raise RuntimeError("Bundled Node runtime is unavailable")
    return str(node), str(npm)


def install_api(root, node, npm, *, development=False):
    digest = hashlib.sha256((root / "package-lock.json").read_bytes()).hexdigest()
    version = subprocess.check_output([node, "--version"], text=True).strip()
    expected = f"{version}:{digest}:{development}"
    stamp = root / "node_modules" / ".auralis-lock"
    if stamp.is_file() and stamp.read_text() == expected:
        return
    env = {
        k: v
        for k, v in os.environ.items()
        if k not in {"HF_TOKEN", "PROVIDER_BETA_TOKEN", "NODE_OPTIONS", "LD_PRELOAD"}
    }
    env["PATH"] = str(Path(node).parent) + os.pathsep + env.get("PATH", "")
    subprocess.run(
        [
            node,
            npm,
            "ci",
            *(["--include=dev"] if development else ["--omit=dev"]),
            "--no-audit",
            "--no-fund",
        ],
        cwd=root,
        env=env,
        check=True,
        timeout=300,
    )
    stamp.write_text(expected)


def install_website(client, node, npm, port):
    if not (client / "package.json").is_file():
        if os.environ.get("SPACE_ID"):
            raise RuntimeError("Website source is missing from the deployment")
        return None
    install_api(client, node, npm, development=True)
    host = os.environ.get("SPACE_HOST", "")
    site = (
        f"https://{host}"
        if host
        else os.environ.get("PUBLIC_SITE_URL", f"http://localhost:{port}")
    )
    internal = f"http://127.0.0.1:{port}"
    digest = hashlib.sha256(f"{site}:{internal}".encode())
    sources = list(client.glob("*.mjs")) + list(client.glob("*.json"))
    for folder in ("src", "public"):
        sources.extend((client / folder).rglob("*"))
    for path in sorted(sources):
        relative = path.relative_to(client)
        if (
            relative.parts[0] in {"src", "public"}
            or len(relative.parts) == 1
            and path.suffix in {".mjs", ".json"}
        ):
            if path.is_file():
                digest.update(str(relative).encode())
                digest.update(path.read_bytes())
    dist = client / "dist"
    stamp = dist / ".auralis-build"
    if (
        stamp.is_file()
        and stamp.read_text() == digest.hexdigest()
        and (dist / "server/entry.mjs").is_file()
    ):
        return dist
    env = child_env(port, 7862)
    env.update(
        AURALIS_EMBEDDED="true",
        API_BASE_INTERNAL=internal,
        PUBLIC_SITE_URL=site,
        WORKERS_CI="0",
    )
    env["PATH"] = str(Path(node).parent) + os.pathsep + env.get("PATH", "")
    subprocess.run(
        [node, "node_modules/astro/bin/astro.mjs", "build"],
        cwd=client,
        env=env,
        check=True,
        timeout=300,
    )
    stamp.write_text(digest.hexdigest())
    return dist


def child_env(public_port, studio_port):
    env = dict(os.environ)
    # Deployment credentials and GPU startup hooks do not belong in the Node child.
    for key in ["HF_TOKEN", "NODE_OPTIONS", "LD_PRELOAD"]:
        env.pop(key, None)
    env.update(
        PORT=str(public_port), GRADIO_INTERNAL_ORIGIN=f"http://127.0.0.1:{studio_port}"
    )
    env.setdefault("NODE_ENV", "production")
    host = os.environ.get("SPACE_HOST", "")
    env.setdefault(
        "SITE_ORIGIN", f"https://{host}" if host else f"http://localhost:{public_port}"
    )
    env.setdefault("DATABASE_PATH", "/tmp/auralis-data/auralis.sqlite")
    return env


def wait_api(process, port, timeout=45):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("API process exited during startup")
        try:
            with urllib.request.urlopen(
                f"http://127.0.0.1:{port}/api/v1/healthz", timeout=1
            ) as response:
                if response.status == 200:
                    return
        except (OSError, urllib.error.URLError):
            time.sleep(0.15)
    raise RuntimeError("API startup timed out")


def stop_api(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def build_studio():
    import gradio as gr

    with gr.Blocks(
        title="Auralis Audio Studio", analytics_enabled=False, delete_cache=(600, 600)
    ) as demo:
        gr.Markdown(
            "# Auralis Audio Studio\nInspect the frequency balance and level of your audio. The first 30 seconds are analyzed. Upload only audio you have permission to use."
        )
        audio = gr.Audio(sources=["upload"], type="numpy", label="Audio excerpt")
        output = gr.JSON(label="Spectral analysis")
        gr.Button("Analyze audio", variant="primary").click(
            analyze_excerpt,
            inputs=audio,
            outputs=output,
            concurrency_limit=1,
            api_name="analyze_audio",
        )
        gr.Markdown(
            "Listening service: [process health](/api/v1/healthz) · [catalog availability](/api/v1/status)"
        )
    return demo.queue(max_size=8, default_concurrency_limit=1)


# Gradio's managed launcher discovers this object in the entrypoint module.
# Keep the actual GPU callback directly on the event, not hidden in a closure.
demo = build_studio()


def main():
    root = Path(os.environ.get("AURALIS_API_ROOT", str(ROOT))).resolve()
    public_port = int(os.environ.get("PORT", "7860"))
    studio_port = int(os.environ.get("AURALIS_STUDIO_PORT", "7862"))
    if public_port == studio_port:
        raise RuntimeError("API and studio need different ports")
    node, npm = node_tools()
    install_api(root, node, npm)
    client = Path(os.environ.get("AURALIS_CLIENT_ROOT", str(root / "client"))).resolve()
    website = install_website(client, node, npm, public_port)
    env = child_env(public_port, studio_port)
    if website:
        env["WEBSITE_DIST"] = str(website)
    process = subprocess.Popen([node, "src/index.js"], cwd=root, env=env)
    stopped = threading.Event()

    def stop(*_):
        stopped.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, stop)
    try:
        wait_api(process, public_port)
        space_host = os.environ.get("SPACE_HOST", "")
        public_root = f"https://{space_host}/studio" if space_host else "/studio"
        # Standard launch is intentional: spaces registers its startup report here.
        demo.launch(
            server_name="127.0.0.1",
            server_port=studio_port,
            root_path=public_root,
            share=False,
            ssr_mode=False,
            prevent_thread_lock=True,
            show_error=False,
            footer_links=[],
            max_file_size="24mb",
            enable_monitoring=False,
            blocked_paths=[str(root)],
            quiet=True,
        )
        while not stopped.wait(1):
            if process.poll() is not None:
                raise RuntimeError("API process stopped")
            if not demo.server.thread.is_alive():
                raise RuntimeError("Audio studio stopped")
    finally:
        try:
            if demo is not None:
                demo.close()
        finally:
            stop_api(process)


if __name__ == "__main__":
    main()
