"""Connector supervision never needs a real tunnel or network access in tests."""
import asyncio
from unittest.mock import AsyncMock

import pytest

from src.core.tunnel import CloudflareTunnelKeeper


async def test_disabled_connector_does_not_start() -> None:
    keeper = CloudflareTunnelKeeper("")
    keeper.start()
    assert keeper._task is None
    await keeper.stop()


async def test_missing_binary_is_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    keeper = CloudflareTunnelKeeper("test-token")
    ensure = AsyncMock(return_value=None)
    keeper.ensure_binary = ensure

    async def stop_after_retry(_delay: float) -> None:
        if ensure.await_count == 2:
            keeper._stopping = True

    monkeypatch.setattr(asyncio, "sleep", stop_after_retry)
    await keeper._supervise()
    assert ensure.await_count == 2
    assert keeper.running is False


async def test_connector_passes_token_only_in_environment_and_restarts(monkeypatch: pytest.MonkeyPatch) -> None:
    keeper = CloudflareTunnelKeeper("test-token", protocol="invalid")
    keeper.ensure_binary = AsyncMock(return_value="/test/cloudflared")
    exits = 0

    class Process:
        async def wait(self) -> int:
            nonlocal exits
            exits += 1
            if exits == 2:
                keeper._stopping = True
            return 1

    spawn = AsyncMock(side_effect=lambda *args, **kwargs: Process())
    monkeypatch.setattr(asyncio, "create_subprocess_exec", spawn)
    monkeypatch.setattr(asyncio, "sleep", AsyncMock())
    await keeper._supervise()
    assert spawn.await_count == 2
    assert keeper.restarts == 1
    assert keeper.running is False
    args, kwargs = spawn.call_args
    assert args == ('/test/cloudflared', 'tunnel', '--no-autoupdate', '--protocol', 'http2', '--loglevel', 'warn', 'run')
    assert 'test-token' not in args
    assert kwargs['env']['TUNNEL_TOKEN'] == 'test-token'
    assert kwargs['stderr'] == asyncio.subprocess.DEVNULL
    assert 'test-token' not in str(keeper.diagnostics())
