"""Lyrics pipeline: embedded ID3 first, then an online lyrics library, with long-lived caching.

Order matters — embedded tags are free (we already have the first bytes of the
audio) and are the only source that can be perfectly in sync with the file being
streamed. The online library is the fallback, and a negative result is cached too so a track
without lyrics is not re-queried on every page view.
"""

from __future__ import annotations

import io
import json
import logging
import re
import time
from dataclasses import dataclass
from typing import Any

import httpx

from ..core.config import Settings, get_settings
from ..core.logging import safe_reason

log = logging.getLogger("auralis.lyrics")

# Noise in upload titles that breaks lyric matching.
_NOISE_PATTERNS = [
    r"\((?:official|lyrics?|music|hd|hq|audio|video|visuali[sz]er)[^)]*\)",
    r"\[(?:official|lyrics?|music|hd|hq|audio|video|visuali[sz]er|free download|out now)[^\]]*\]",
    r"\b(?:official\s*(?:video|audio|music\s*video)|lyric\s*video|visuali[sz]er)\b",
    r"\b(?:prod\.?\s*by\s+[^,)]+|feat\.?\s+[^,)]+|ft\.?\s+[^,)]+)\b",
    r"\b(?:free\s*download|out\s*now|premiere|exclusive|radio\s*edit)\b",
    r"\b(?:remaster(?:ed)?(?:\s*\d{4})?)\b",
]
_NOISE_RE = [re.compile(pattern, re.IGNORECASE) for pattern in _NOISE_PATTERNS]
_EMOJI_RE = re.compile("[\U0001f300-\U0001faff\U00002600-\U000027bf\U0001f000-\U0001f2ff]+")
_SEPARATORS = re.compile(r"\s*[-–—]\s*|\s*\|\s*|\s*//\s*")


@dataclass(slots=True)
class _CacheItem:
    value: dict[str, Any]
    expires_at: float


class LyricsService:
    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._cache: dict[str, _CacheItem] = {}
        self._client: httpx.AsyncClient | None = None

    async def _http(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(
                timeout=httpx.Timeout(10.0, connect=5.0),
                headers={"User-Agent": self.settings.lyrics_user_agent, "Accept": "application/json"},
            )
        return self._client

    async def close(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()

    # ------------------------------------------------------------------ cleaning
    @staticmethod
    def clean_title(title: str) -> str:
        cleaned = _EMOJI_RE.sub(" ", title or "")
        for pattern in _NOISE_RE:
            cleaned = pattern.sub(" ", cleaned)
        cleaned = _SEPARATORS.split(cleaned)[0]
        cleaned = re.sub(r"[\"'`]", "", cleaned)
        # Removing a parenthetical can leave an empty bracket pair behind.
        cleaned = re.sub(r"\s*[([{]\s*[)\]}]\s*", " ", cleaned)
        cleaned = re.sub(r"\s{2,}", " ", cleaned).strip(" -–—.")
        return cleaned or (title or "").strip()

    @staticmethod
    def split_artist(title: str, artist: str) -> tuple[str, str]:
        """Upload titles are often "Artist - Title"; recover the real pair."""
        artist = (artist or "").strip()
        title = (title or "").strip()
        parts = _SEPARATORS.split(title, maxsplit=1)
        if len(parts) == 2 and 2 < len(parts[0]) < 60:
            first, second = parts[0].strip(), parts[1].strip()
            if first.lower() in {"prod", "prod.", "beat"}:
                return artist, title
            return first, second
        return artist, title

    # ------------------------------------------------------------------ pipeline
    async def get(
        self,
        track_id: str,
        *,
        title: str,
        artist: str,
        duration_ms: int,
        audio_head: bytes | None = None,
    ) -> dict[str, Any]:
        if track_id in self._cache and self._cache[track_id].expires_at > time.time():
            return self._cache[track_id].value

        result: dict[str, Any] = {"type": "none", "lines": [], "source": "none", "plain": None, "instrumental": False}

        embedded = self._from_id3(audio_head or b"")
        if embedded is not None:
            result = embedded
        else:
            try:
                remote = await self._from_library(title=title, artist=artist, duration_ms=duration_ms)
            except (httpx.HTTPError, ValueError) as exc:
                log.warning("lyrics lookup failed", extra={"extra_fields": {"track": track_id, "err": safe_reason(exc)}})
                remote = None
            if remote is not None:
                result = remote

        ttl = 60 * 60 * 24 * 7 if result["type"] != "none" else 60 * 60 * 6
        self._cache[track_id] = _CacheItem(result, time.time() + ttl)
        if len(self._cache) > 5000:
            for key in list(self._cache)[:1000]:
                self._cache.pop(key, None)
        return result

    def _from_id3(self, head: bytes) -> dict[str, Any] | None:
        if len(head) < 128:
            return None
        try:
            from mutagen.id3 import ID3
            from mutagen.mp3 import MP3  # noqa: F401 - ensures the format is understood
        except ImportError:  # pragma: no cover - mutagen is a hard dependency
            return None
        try:
            tags = ID3(io.BytesIO(head))
        except Exception:  # noqa: BLE001 - truncated or absent tag block is normal
            return None

        for frame in tags.getall("SYLT"):
            lines = self._parse_sylt(frame)
            if lines:
                return {"type": "synced", "lines": lines, "source": "id3:sylt", "plain": "\n".join(line["text"] for line in lines), "instrumental": False}

        for frame in tags.getall("USLT"):
            text = (frame.text or "").strip()
            if text:
                return {
                    "type": "plain",
                    "lines": [{"t": None, "text": line} for line in text.splitlines() if line.strip()],
                    "source": "id3:uslt",
                    "plain": text,
                    "instrumental": False,
                }
        return None

    @staticmethod
    def _parse_sylt(frame: Any) -> list[dict[str, Any]]:
        lines: list[dict[str, Any]] = []
        entries = getattr(frame, "text", None) or []
        for entry in entries:
            if isinstance(entry, tuple) and len(entry) >= 2:
                text, stamp = entry[0], entry[1]
                try:
                    if isinstance(stamp, (int, float)):
                        seconds = float(stamp) / 1000.0
                    else:
                        seconds = float(stamp)
                except (TypeError, ValueError):
                    continue
                if str(text).strip():
                    lines.append({"t": round(max(0.0, seconds), 2), "text": str(text).strip()})
        return lines

    async def _from_library(self, *, title: str, artist: str, duration_ms: int) -> dict[str, Any] | None:
        guess_artist, guess_title = self.split_artist(title, artist)
        clean_title = self.clean_title(guess_title)
        queries = [
            {"track_name": clean_title, "artist_name": guess_artist},
            {"q": f"{clean_title} {guess_artist}"},
        ]
        client = await self._http()
        best: dict[str, Any] | None = None
        best_score = -1.0
        for params in queries:
            try:
                response = await client.get(f"{self.settings.lyrics_api_base}/api/search", params=params)
                if response.status_code != 200:
                    continue
                candidates = response.json()
            except (httpx.HTTPError, ValueError):
                continue
            if not isinstance(candidates, list):
                continue
            for candidate in candidates[:12]:
                score = self._score(candidate, clean_title, guess_artist, duration_ms)
                if score > best_score:
                    best_score = score
                    best = candidate
        if best is None or best_score < 0.45:
            return None
        if best.get("instrumental"):
            return {"type": "none", "lines": [], "source": "library", "plain": None, "instrumental": True}
        synced = best.get("syncedLyrics")
        if synced:
            lines = self._parse_lrc(synced)
            if lines:
                return {
                    "type": "synced",
                    "lines": lines,
                    "source": "library",
                    "plain": best.get("plainLyrics"),
                    "instrumental": False,
                }
        plain = best.get("plainLyrics")
        if plain:
            return {
                "type": "plain",
                "lines": [{"t": None, "text": line} for line in plain.splitlines() if line.strip()],
                "source": "library",
                "plain": plain,
                "instrumental": False,
            }
        return None

    @staticmethod
    def _score(candidate: dict[str, Any], title: str, artist: str, duration_ms: int) -> float:
        def similarity(a: str, b: str) -> float:
            a_tokens = set(re.findall(r"[a-z0-9]+", a.lower()))
            b_tokens = set(re.findall(r"[a-z0-9]+", b.lower()))
            if not a_tokens or not b_tokens:
                return 0.0
            return len(a_tokens & b_tokens) / len(a_tokens | b_tokens)

        score = 0.6 * similarity(candidate.get("trackName", ""), title)
        score += 0.3 * similarity(candidate.get("artistName", ""), artist)
        duration = candidate.get("duration")
        if duration and duration_ms:
            delta = abs(float(duration) - duration_ms / 1000.0)
            score += 0.25 if delta < 3 else 0.1 if delta < 10 else 0.0
        return score

    @staticmethod
    def _parse_lrc(text: str) -> list[dict[str, Any]]:
        pattern = re.compile(r"\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]")
        lines: list[dict[str, Any]] = []
        for raw in text.splitlines():
            stamps = list(pattern.finditer(raw))
            if not stamps:
                continue
            content = pattern.sub("", raw).strip()
            if not content:
                continue
            for stamp in stamps:
                minutes = int(stamp.group(1))
                seconds = int(stamp.group(2))
                fraction = stamp.group(3)
                millis = int(fraction.ljust(3, "0")) if fraction else 0
                lines.append({"t": round(minutes * 60 + seconds + millis / 1000.0, 2), "text": content})
        lines.sort(key=lambda item: item["t"])
        # Drop consecutive duplicates produced by multi-stamp lines.
        deduped: list[dict[str, Any]] = []
        for line in lines:
            if not deduped or deduped[-1]["text"] != line["text"] or deduped[-1]["t"] != line["t"]:
                deduped.append(line)
        return deduped


def dump(result: dict[str, Any]) -> str:  # pragma: no cover - debugging helper
    return json.dumps(result, ensure_ascii=False)[:400]
