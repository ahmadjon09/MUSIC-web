from __future__ import annotations

import os

import pytest

os.environ.setdefault("SESSION_SECRET", "recognize-test-secret")

from src.services import recognize as recognize_module  # noqa: E402
from src.services.recognize import Recognizer  # noqa: E402


class FakeFingerprintClient:
    def __init__(self) -> None:
        self.closed = False

    async def __aenter__(self) -> "FakeFingerprintClient":
        return self

    async def __aexit__(self, *_args: object) -> None:
        self.closed = True

    async def recognize(self, _path: str) -> dict[str, object]:
        return {"track": {"title": "Test title", "subtitle": "Test artist"}}


@pytest.mark.asyncio
async def test_fingerprint_client_is_used_as_an_async_context(monkeypatch: pytest.MonkeyPatch) -> None:
    client = FakeFingerprintClient()
    monkeypatch.setattr(recognize_module, "fingerprint_client", lambda: client)

    result = await Recognizer()._fingerprint("/tmp/clip.m4a")  # noqa: SLF001

    assert result is not None
    assert (result["title"], result["artist"]) == ("Test title", "Test artist")
    assert client.closed
