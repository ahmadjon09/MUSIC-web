"""Generated vector avatars: one distinct, modern SVG per account.

The seed is a hash of the account (see ``accounts.make_avatar_seed``), so an
avatar never changes and never needs storing: the SVG is rebuilt from the seed on
request and cached for a year. Nothing user-controlled reaches the markup; every
value is derived from hex digits, so there is no injection surface.

Look: a soft two-colour gradient tile (colours picked in HSL from the hash, kept
in a saturated-but-not-neon range), with one of four compositions on top, drawn
in translucent white so any palette stays legible:

* ``bars``   an equalizer, the signature motif for a music service
* ``orbs``   overlapping discs
* ``rings``  offset concentric rings
* ``wave``   layered sine ribbons

A 256-bit seed gives far more combinations than there will be accounts.
"""

from __future__ import annotations

import math
import re

_SEED = re.compile(r"[0-9a-f]{16,64}")
SIZE = 128


def valid_seed(seed: str) -> bool:
    return bool(_SEED.fullmatch(seed or ""))


def _bytes(seed: str) -> list[int]:
    padded = (seed * 4)[:64]
    return [int(padded[i : i + 2], 16) for i in range(0, 64, 2)]


def _hsl(h: float, s: float, lightness: float) -> str:
    return f"hsl({h % 360:.0f} {s:.0f}% {lightness:.0f}%)"


def _bars(b: list[int]) -> str:
    count = 5 + b[6] % 3  # 5-7 bars
    gap = 5
    width = (SIZE - 36 - gap * (count - 1)) / count
    out = []
    for i in range(count):
        height = 22 + (b[8 + i] / 255) * 56
        x = 18 + i * (width + gap)
        y = (SIZE - height) / 2 + ((b[16 + i] % 9) - 4)
        out.append(
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{width:.1f}" height="{height:.1f}" rx="{width / 2:.1f}" '
            f'fill="#fff" fill-opacity="{0.78 + (b[24 + i] % 20) / 100:.2f}"/>'
        )
    return "".join(out)


def _orbs(b: list[int]) -> str:
    out = []
    for i in range(3):
        cx = 30 + (b[8 + i * 2] / 255) * 68
        cy = 30 + (b[9 + i * 2] / 255) * 68
        r = 20 + (b[20 + i] / 255) * 26
        out.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}" fill="#fff" fill-opacity="{0.16 + i * 0.1:.2f}"/>')
    dx = 36 + (b[26] / 255) * 56
    dy = 36 + (b[27] / 255) * 56
    out.append(f'<circle cx="{dx:.1f}" cy="{dy:.1f}" r="7" fill="#fff" fill-opacity="0.92"/>')
    return "".join(out)


def _rings(b: list[int]) -> str:
    cx = 50 + (b[8] / 255) * 28
    cy = 50 + (b[9] / 255) * 28
    out = []
    for i in range(3):
        r = 14 + i * 16 + (b[10 + i] % 5)
        out.append(
            f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r:.1f}" fill="none" stroke="#fff" '
            f'stroke-opacity="{0.9 - i * 0.22:.2f}" stroke-width="{5 - i}"/>'
        )
    out.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="5" fill="#fff"/>')
    return "".join(out)


def _wave(b: list[int]) -> str:
    out = []
    for i in range(3):
        amp = 8 + (b[8 + i] / 255) * 14
        phase = (b[12 + i] / 255) * math.tau
        base = 52 + i * 20
        points = []
        for step in range(0, SIZE + 1, 8):
            y = base + amp * math.sin(step / 128 * math.tau * 1.5 + phase)
            points.append(f"{step},{y:.1f}")
        out.append(
            f'<polyline points="{" ".join(points)}" fill="none" stroke="#fff" stroke-linecap="round" '
            f'stroke-linejoin="round" stroke-width="{7 - i}" stroke-opacity="{0.92 - i * 0.24:.2f}"/>'
        )
    return "".join(out)


_STYLES = (_bars, _orbs, _rings, _wave)


def avatar_svg(seed: str) -> str:
    """The SVG for ``seed`` (hex). Raises ``ValueError`` for anything else."""
    if not valid_seed(seed):
        raise ValueError("avatar seed must be 16-64 hex characters")
    b = _bytes(seed)
    hue = (b[0] * 256 + b[1]) % 360
    shift = 50 + b[2] % 90
    c1 = _hsl(hue, 68 + b[3] % 18, 52 + b[4] % 8)
    c2 = _hsl(hue + shift, 70 + b[5] % 16, 40 + b[7] % 10)
    angle = b[28] * 360 / 255
    body = _STYLES[b[29] % len(_STYLES)](b)
    # A per-avatar id: several avatars inlined into one page must not share a gradient.
    gid = f"av{seed[:8].lower()}"
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {SIZE} {SIZE}" width="{SIZE}" height="{SIZE}" '
        f'role="img" aria-label="Avatar">'
        f'<defs><linearGradient id="{gid}" gradientTransform="rotate({angle:.0f} .5 .5)">'
        f'<stop offset="0" stop-color="{c1}"/><stop offset="1" stop-color="{c2}"/></linearGradient></defs>'
        f'<rect width="{SIZE}" height="{SIZE}" fill="url(#{gid})"/>{body}</svg>'
    )
