"""One server: the two-service split left no code, deploy wiring or docs behind."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_the_audio_streamer_service_and_its_worker_are_gone() -> None:
    """The API serves its own audio. A second service, its Cloudflare Worker and
    the Rust reference implementation are not part of this repository."""
    for gone in ("streamer", "stream-worker", "rust"):
        assert not (ROOT / gone).exists(), gone
    # The architecture doc used to be split in two; the split doc is gone with the service.
    architecture = (ROOT / "docs" / "ARCHITECTURE.md").read_text()
    assert "ARCHITECTURE-SPLIT" not in architecture
    for gone in ("deploy-streamer.yml", "deploy-stream-worker.yml"):
        assert not (ROOT / ".github" / "workflows" / gone).exists(), gone


def test_no_code_still_reaches_for_a_second_stream_server() -> None:
    """No resolver, config, probe, status component or client field mentions one."""
    for relative in (
        "server/src/services/streamer.py",
        "server/tests/test_streamer.py",
    ):
        assert not (ROOT / relative).exists(), relative

    config = (ROOT / "server" / "src" / "core" / "config.py").read_text()
    assert "STREAMER_" not in config
    assert "streamer" not in config.lower()

    catalog = (ROOT / "server" / "src" / "api" / "routes_catalog.py").read_text()
    assert "streamer" not in catalog.lower()

    status = (ROOT / "server" / "src" / "services" / "status_store.py").read_text()
    assert "streamer" not in status.lower()


def test_kyums_origins_stay_on_the_default_allow_list() -> None:
    """Kyum's origins are allowed even if ALLOWED_ORIGINS is forgotten."""
    config = (ROOT / "server" / "src" / "core" / "config.py").read_text()
    assert '"https://kyum.vebox.uz"' in config
    assert '"https://kyum.uz"' in config
