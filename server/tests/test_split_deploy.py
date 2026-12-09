"""The two-service split ships with its own deploy wiring and docs pins."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_streamer_deploy_mirrors_its_directory_only() -> None:
    workflow = (ROOT / ".github" / "workflows" / "deploy-streamer.yml").read_text()
    assert "streamer/ space/" in workflow
    assert "rust/streamer" not in workflow
    assert "HF_STREAMER_SPACE_ID" in workflow
    assert "rsync -a --delete" in workflow
    # The streamer Space sits on a *different* HF account than the API Space:
    # the deploy must use the dedicated token and must never fall back to the
    # API account's HF_TOKEN.
    assert "secrets.HF_TOKEN_STREAMER" in workflow
    assert "secrets.HF_TOKEN }" not in workflow
    # The provisioned space (host: https://johny7d-auralis2rustedit.hf.space).
    assert "johny7d/auralis2rustedit" in workflow


def test_streamer_space_is_a_gradio_sdk_space_with_a_healthcheck_route() -> None:
    """The deployed streamer runs the Gradio SDK (the free tier allows no new
    Docker Spaces); the Rust original stays in rust/ as the reference implementation."""
    readme = (ROOT / "streamer" / "README.md").read_text()
    assert "sdk: gradio" in readme
    assert "app_file: app.py" in readme
    assert '"6.31.0"' in readme
    source = (ROOT / "streamer" / "app.py").read_text()
    assert '"/healthz"' in source
    assert '"/stream/{track_id}"' in source
    assert "ssr_mode=False" in source
    reference = (ROOT / "rust" / "streamer" / "README.md").read_text()
    assert "sdk: docker" in reference  # the reference keeps its own documentation


def test_streamer_readme_is_a_gradio_sdk_space_readme() -> None:
    readme = (ROOT / "streamer" / "README.md").read_text()
    assert "title: Auralis Streamer" in readme
    assert readme.count("---") >= 2
    assert "sdk: gradio" in readme
    assert 'sdk_version: "6.31.0"' in readme
    assert 'python_version: "3.12"' in readme
    assert "app_file: app.py" in readme
    assert "pinned: false" in readme
    assert "short_description:" in readme


def test_api_defaults_to_the_configured_second_space() -> None:
    """Production resolves target the stream Space unless an operator overrides it."""
    config = (ROOT / "server" / "src" / "core" / "config.py").read_text()
    assert 'env_str("STREAMER_BASE_URL", "") or "https://johny7d-auralis2rustedit.hf.space"' in config
    assert 'env_str("STREAMER_PUBLIC_URL", "") or "https://dns.vebox.uz"' in config
    worker = (ROOT / "stream-worker" / "wrangler.jsonc").read_text()
    assert '"pattern": "dns.vebox.uz/stream/*"' in worker
    # Kyum's origins are on the default allow-list even if the variable is forgotten.
    assert '"https://kyum.vebox.uz"' in config
    assert '"https://kyum.uz"' in config
