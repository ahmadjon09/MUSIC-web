"""Keeping the extractor library fresh without a redeploy.

Upstream catalogues change their internals regularly; an extractor that worked in
the morning can fail by the evening. A Space image is frozen at build time, so the
process checks PyPI on boot and every ``extractor_autoupdate_hours`` hours and
installs a newer release into the running environment. The version in use is
reported by ``/healthz`` so a stale extractor is visible, not invisible.

If the environment is read-only or offline, the check is a no-op and logs once.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import urllib.request
from typing import Any

from ..core.config import Settings, get_settings
from ..core.logging import safe_reason

log = logging.getLogger("auralis.maintenance")

PYPI_URL = "https://pypi.org/pypi/yt-dlp/json"


def current_version() -> str:
    try:
        import yt_dlp

        return yt_dlp.version.__version__
    except Exception:  # noqa: BLE001
        return "unknown"


def _latest_version(timeout: float = 10.0) -> str | None:
    try:
        request = urllib.request.Request(PYPI_URL, headers={"Accept": "application/json"})
        with urllib.request.urlopen(request, timeout=timeout) as response:
            payload: dict[str, Any] = json.loads(response.read())
        return str(payload.get("info", {}).get("version") or "") or None
    except Exception:  # noqa: BLE001 - offline is a normal condition
        return None


def _install(version: str) -> bool:
    import subprocess

    result = subprocess.run(
        [sys.executable, "-m", "pip", "install", "--no-input", "--disable-pip-version-check",
         "--quiet", f"yt-dlp=={version}"],
        capture_output=True,
        timeout=180,
    )
    return result.returncode == 0


class ExtractorKeeper:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._task: asyncio.Task[None] | None = None
        self.last_check: float | None = None
        self.last_result: str = "not_run"

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._task = asyncio.create_task(self._loop())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
            self._task = None

    async def _loop(self) -> None:
        await asyncio.sleep(5)  # let the app finish booting
        while True:
            try:
                await self._check_once()
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001
                log.warning("extractor check failed", extra={"extra_fields": {"err": safe_reason(exc)}})
            await asyncio.sleep(max(1, self.settings.extractor_autoupdate_hours) * 3600)

    async def _check_once(self) -> None:
        import time

        self.last_check = time.time()
        loop = asyncio.get_running_loop()
        installed = current_version()
        latest = await loop.run_in_executor(None, _latest_version)
        if not latest:
            self.last_result = "offline"
            log.info("extractor update check skipped (offline)")
            return
        if latest == installed:
            self.last_result = f"current:{installed}"
            return
        log.info("updating the extractor", extra={"extra_fields": {"from": installed, "to": latest}})
        ok = await loop.run_in_executor(None, _install, latest)
        self.last_result = f"updated:{latest}" if ok else f"update_failed:{installed}->{latest}"
        if ok:
            log.info("extractor updated", extra={"extra_fields": {"version": latest}})
        else:
            log.warning("extractor update failed", extra={"extra_fields": {"version": latest}})
