"""ZeroGPU startup report for uvicorn-served Spaces.

Why this exists (spaces 0.51.x, read from the installed package):

* ``spaces/zero/__init__.py`` defines ``startup()`` — which POSTs the
  startup report to the ZeroGPU device API — and registers it with
  ``gradio.one_launch(startup)``, a wrapper around ``Blocks.launch()``.
* This app never calls ``launch()``: Gradio is mounted on FastAPI and the
  whole thing is served by uvicorn. So the report is never sent, the
  decorated ``@spaces.GPU`` function sits in ``decorator.decorated_cache``
  unreported, and ZeroGPU stops the Space with
  "No @spaces.GPU function detected during startup".

The fix is to send the report ourselves, once, right before uvicorn
starts — the same workaround used by other FastAPI+mount_gradio_app
Spaces (and Tencent's Hunyuan3D Space: ``from spaces import zero;
zero.startup()``).

Off ZeroGPU this is a strict no-op: ``spaces.zero.startup`` only exists
when ``Config.zero_gpu`` (env ``SPACES_ZERO_GPU``) is true, and the
``spaces`` package is absent outside the Spaces builder anyway.
"""

from __future__ import annotations

import logging
import os

log = logging.getLogger("auralis.zero_gpu")

_TRUTHY = {"1", "t", "true"}  # mirrors spaces.config.boolean()


def report_zero_gpu_startup() -> bool:
    """Send the ZeroGPU startup report if running on ZeroGPU hardware.

    Returns True only when the report was actually sent. Never raises:
    a failed report must not take the API down with it (ZeroGPU will
    surface its own error), but it is logged at error level because on
    a ZeroGPU Space it means the Space will be stopped.
    """
    if os.getenv("SPACES_ZERO_GPU", "").lower() not in _TRUTHY:
        return False
    try:
        from spaces import zero
    except Exception as exc:  # noqa: BLE001 - package missing/broken off-Space
        log.error("ZeroGPU env detected but `spaces` is unusable: %s", exc)
        return False
    startup = getattr(zero, "startup", None)
    if startup is None:
        log.error("ZeroGPU env detected but spaces.zero.startup is unavailable")
        return False
    try:
        startup()
    except Exception as exc:  # noqa: BLE001 - device API hiccup; see docstring
        log.error("ZeroGPU startup report failed: %s", exc)
        return False
    log.info("ZeroGPU startup report sent")
    return True
