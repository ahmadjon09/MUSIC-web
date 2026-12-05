"""Supervise an optional Cloudflare Tunnel connector without exposing its token."""

from __future__ import annotations

import asyncio
import contextlib
import logging
import os
import platform
import shutil
import stat
from pathlib import Path

import httpx

log = logging.getLogger("auralis.tunnel")

_RELEASE_BASE = "https://github.com/cloudflare/cloudflared/releases/latest/download"
_ARCH_MAP = {
    "x86_64": "cloudflared-linux-amd64",
    "amd64": "cloudflared-linux-amd64",
    "aarch64": "cloudflared-linux-arm64",
    "arm64": "cloudflared-linux-arm64",
}


def resolve_binary_name(system: str | None = None, machine: str | None = None) -> str | None:
    sys_name = (system or platform.system()).lower()
    arch = (machine or platform.machine()).lower()
    if sys_name != "linux":
        return None
    return _ARCH_MAP.get(arch)


class CloudflareTunnelKeeper:
    """Downloads (if missing) and supervises ``cloudflared tunnel`` when configured."""

    def __init__(
        self,
        token: str,
        *,
        protocol: str = "http2",
        cache_dir: str | None = None,
    ) -> None:
        self.token = token.strip()
        self.protocol = (protocol or "http2").strip().lower()
        if self.protocol not in {"auto", "http2", "quic"}:
            self.protocol = "http2"
        self.cache_dir = Path(cache_dir or os.path.expanduser("~/.cache/auralis-bin"))
        self._task: asyncio.Task[None] | None = None
        self._proc: asyncio.subprocess.Process | None = None
        self._stopping = False
        self.running = False
        self.restarts = 0
        self.last_error: str | None = None

    @property
    def enabled(self) -> bool:
        return bool(self.token)

    async def ensure_binary(self) -> str | None:
        existing = shutil.which("cloudflared")
        if existing:
            return existing

        cached = self.cache_dir / "cloudflared"
        if cached.is_file() and os.access(cached, os.X_OK):
            return str(cached)

        asset = resolve_binary_name()
        if not asset:
            self.last_error = "unsupported_platform"
            log.warning("cloudflared binary unavailable on this platform")
            return None

        self.cache_dir.mkdir(parents=True, exist_ok=True)
        tmp_path = self.cache_dir / "cloudflared.tmp"
        url = f"{_RELEASE_BASE}/{asset}"
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60.0, connect=10.0), follow_redirects=True) as client:
                async with client.stream("GET", url) as resp:
                    resp.raise_for_status()
                    with open(tmp_path, "wb") as handle:
                        async for chunk in resp.aiter_bytes(65536):
                            handle.write(chunk)
            tmp_path.chmod(tmp_path.stat().st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)
            tmp_path.replace(cached)
            log.info("cloudflared binary ready", extra={"extra_fields": {"path": str(cached)}})
            return str(cached)
        except Exception as exc:  # noqa: BLE001
            self.last_error = type(exc).__name__.lower()
            with contextlib.suppress(OSError):
                tmp_path.unlink(missing_ok=True)
            log.warning("cloudflared download failed", extra={"extra_fields": {"reason": self.last_error}})
            return None

    def start(self) -> None:
        if not self.enabled or self._task is not None:
            return
        self._stopping = False
        self._task = asyncio.create_task(self._supervise(), name="cloudflare-tunnel")

    async def _supervise(self) -> None:
        backoff = 2.0
        while not self._stopping:
            binary = await self.ensure_binary()
            if not binary:
                await asyncio.sleep(backoff)
                backoff = min(30.0, backoff * 1.8)
                continue
            cmd = [
                binary,
                "tunnel",
                "--no-autoupdate",
                "--protocol",
                self.protocol,
                "--loglevel",
                "warn",
                "run",
            ]
            # Pass TUNNEL_TOKEN via environment rather than argv so process listings
            # (`ps aux`) never expose the secret token.
            env = {**os.environ, "TUNNEL_TOKEN": self.token}
            try:
                self._proc = await asyncio.create_subprocess_exec(
                    *cmd,
                    env=env,
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.DEVNULL,
                )
                self.running = True
                self.last_error = None
                log.info(
                    "cloudflare tunnel connector started",
                    extra={"extra_fields": {"protocol": self.protocol, "restarts": self.restarts}},
                )
                code = await self._proc.wait()
                self.running = False
                if self._stopping:
                    break
                self.restarts += 1
                self.last_error = f"exit_{code}"
                log.warning(
                    "cloudflare tunnel exited; restarting",
                    extra={"extra_fields": {
                        "code": code,
                        "restarts": self.restarts,
                    }},
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                self.running = False
                self.last_error = type(exc).__name__.lower()
                log.warning("cloudflare tunnel launch error", extra={"extra_fields": {"reason": self.last_error}})

            await asyncio.sleep(backoff)
            backoff = min(30.0, backoff * 1.8)

    async def stop(self) -> None:
        self._stopping = True
        proc = self._proc
        if proc is not None and proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), timeout=4.0)
            except asyncio.TimeoutError:
                with contextlib.suppress(ProcessLookupError):
                    proc.kill()
                await proc.wait()
        if self._task is not None:
            self._task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._task
            self._task = None
        self.running = False

    def diagnostics(self) -> dict[str, object]:
        return {
            "enabled": self.enabled,
            "running": self.running,
            "protocol": self.protocol,
            "restarts": self.restarts,
            "last_error": self.last_error,
        }
