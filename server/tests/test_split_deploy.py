"""The two-service split ships with its own deploy wiring — and only two workflows."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_only_the_two_hugging_face_deploys_remain() -> None:
    """Everything else (CI, Cloudflare, Kyum, streamer CI) was removed."""
    workflows = sorted(path.name for path in (ROOT / ".github" / "workflows").glob("*.yml"))
    assert workflows == ["deploy-huggingface.yml", "deploy-streamer.yml"]


def test_streamer_deploy_mirrors_its_directory_only() -> None:
    workflow = (ROOT / ".github" / "workflows" / "deploy-streamer.yml").read_text()
    assert "streamer/" in workflow
    assert "HF_STREAMER_SPACE_ID" in workflow
    assert "rsync -a --delete" in workflow
    # The streamer Space sits on a *different* HF account than the API Space:
    # the deploy must use the dedicated token and must never fall back to the
    # API account's HF_TOKEN.
    assert "secrets.HF_TOKEN_STREAMER" in workflow
    assert "secrets.HF_TOKEN }" not in workflow
    # The provisioned space (host: https://johny7d-auralis2rustedit.hf.space).
    assert "johny7d/auralis2rustedit" in workflow


def test_streamer_is_a_gradio_space_with_both_routes() -> None:
    readme = (ROOT / "streamer" / "README.md").read_text()
    assert "sdk: gradio" in readme
    assert "app_file: app.py" in readme
    source = (ROOT / "streamer" / "app.py").read_text()
    assert '"/healthz"' in source
    assert '"/stream/{track_id}"' in source
    # Mounted after the routes, so the status page never shadows them.
    assert source.index('"/stream/{track_id}"') < source.index("mount_gradio_app")


def test_api_falls_back_when_the_streamer_is_unconfigured() -> None:
    """Without STREAMER_BASE_URL the resolve URL must stay this process's own."""
    config = (ROOT / "server" / "src" / "core" / "config.py").read_text()
    assert 'streamer_base_url=env_str("STREAMER_BASE_URL", "")' in config
    # Kyum's origins are on the default allow-list even if the variable is forgotten.
    assert '"https://kyum.vebox.uz"' in config
    assert '"https://kyum.uz"' in config
