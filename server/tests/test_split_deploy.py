"""The two-service split ships with its own CI and deploy wiring."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_streamer_ci_builds_lints_tests_and_load_tests() -> None:
    workflow = (ROOT / ".github" / "workflows" / "streamer-ci.yml").read_text()
    # rustfmt is deliberately not a gate (the API side gates on neither formatter);
    # clippy with -D warnings and the tests are the checks that must stay.
    assert "cargo fmt --check" not in workflow
    assert "cargo clippy" in workflow
    assert "cargo test" in workflow
    assert "scripts/load_test.py" in workflow
    assert "--stream-base" in workflow  # the streamer variant of the test


def test_streamer_deploy_mirrors_its_directory_only() -> None:
    workflow = (ROOT / ".github" / "workflows" / "deploy-streamer.yml").read_text()
    assert "rust/streamer/" in workflow
    assert "HF_STREAMER_SPACE_ID" in workflow
    assert "rsync -a --delete" in workflow
    # The streamer Space sits on a *different* HF account than the API Space:
    # the deploy must use the dedicated token and must never fall back to the
    # API account's HF_TOKEN.
    assert "secrets.HF_TOKEN_STREAMER" in workflow
    assert "secrets.HF_TOKEN }" not in workflow
    # The provisioned space (host: https://johny7d-auralis2rustedit.hf.space).
    assert "johny7d/auralis2rustedit" in workflow


def test_streamer_is_a_docker_space_with_a_healthcheck_route() -> None:
    readme = (ROOT / "rust" / "streamer" / "README.md").read_text()
    assert "sdk: docker" in readme
    assert "app_port: 7860" in readme
    dockerfile = (ROOT / "rust" / "streamer" / "Dockerfile").read_text()
    assert "cargo build --release" in dockerfile
    source = (ROOT / "rust" / "streamer" / "src" / "main.rs").read_text()
    assert 'route("/healthz"' in source
    assert 'route("/stream/{track_id}"' in source


def test_api_falls_back_when_the_streamer_is_unconfigured() -> None:
    """Without STREAMER_BASE_URL the resolve URL must stay this process's own."""
    config = (ROOT / "server" / "src" / "core" / "config.py").read_text()
    assert 'streamer_base_url=env_str("STREAMER_BASE_URL", "")' in config
    # Kyum's origins are on the default allow-list even if the variable is forgotten.
    assert '"https://kyum.vebox.uz"' in config
    assert '"https://kyum.uz"' in config
