"""Polite, resilient HTTP access to a scraped source.

What a scraper needs to keep working over months, in one place:

* **Looks like a browser.** A pool of current Chrome, Edge, Firefox and Safari
  profiles. Each carries the headers that browser really sends (client hints only
  for Chromium, ``Sec-Fetch-*``, a matching ``Accept-Language``), and the profile
  stays fixed for a run of requests so cookies and fingerprint stay coherent.
* **Rotates when it is blocked.** A 403/429/503 or a challenge page retires the
  identity (and its proxy, which then cools down) and retries with a new one.
* **Optional proxy pool.** ``PRIMARY_SOURCE_PROXIES`` is a comma-separated list of
  http(s) proxy URLs. Unset means direct connections; when every proxy is cooling
  down the fetcher goes direct rather than failing.
* **Does not hammer.** One shared pacing clock (minimum gap plus jitter between
  request starts) and a concurrency cap, so a burst of searches becomes a trickle.
* **Stops digging when the hole is deep.** A circuit breaker opens after repeated
  failures, answers instantly while open, then lets one trial request through.
* **Bounded.** Hard timeouts, a body-size cap, and every URL is checked to stay on
  the source's own origin.

Failures surface as ``SourceUnavailable``; callers translate that into a silent
fallback. Nothing here knows which site it talks to: the origin is passed in.
"""

from __future__ import annotations

import asyncio
import contextlib
import importlib.util
import logging
import random
import re
import time
from dataclasses import dataclass, field
from typing import AsyncIterator, Awaitable, Callable
from urllib.parse import urljoin, urlsplit

import httpx

from ...core.errors import UpstreamError
from ...core.netsafe import UnsafeUrl, assert_public_url

log = logging.getLogger("auralis.source")


class SourceUnavailable(UpstreamError):
    """The source could not be read right now (timeout, 5xx, breaker open)."""

    code = "source_unavailable"

    def __init__(
        self,
        message: str = "The source is temporarily unavailable.",
        *,
        code: str | None = None,
        http_status: int | None = None,
        body_bytes: int = 0,
        content_type: str = "",
    ) -> None:
        super().__init__(message)
        if code:
            self.code = code
        self.http_status = http_status
        self.body_bytes = body_bytes
        self.content_type = content_type


class SourceBlocked(SourceUnavailable):
    """The source answered with a block or a challenge page."""

    code = "source_blocked"


# --------------------------------------------------------------------------- #
# identities
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class UaProfile:
    ua: str
    family: str  # chromium | firefox | safari
    platform: str  # Windows | macOS | Linux | Android | iOS
    mobile: bool = False
    brands: str = ""  # sec-ch-ua value (chromium only)


def _chromium(version: int, os_token: str, platform: str, *, mobile: bool = False, edge: bool = False) -> UaProfile:
    suffix = " Mobile Safari/537.36" if mobile else " Safari/537.36"
    edge_part = f" Edg/{version}.0.0.0" if edge else ""
    ua = f"Mozilla/5.0 ({os_token}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/{version}.0.0.0{suffix}{edge_part}"
    brand = "Microsoft Edge" if edge else "Google Chrome"
    brands = f'"Chromium";v="{version}", "{brand}";v="{version}", "Not.A/Brand";v="24"'
    return UaProfile(ua=ua, family="chromium", platform=platform, mobile=mobile, brands=brands)


UA_PROFILES: tuple[UaProfile, ...] = (
    _chromium(149, "Windows NT 10.0; Win64; x64", "Windows"),
    _chromium(149, "Windows NT 10.0; Win64; x64", "Windows"),
    _chromium(148, "Windows NT 10.0; Win64; x64", "Windows"),
    _chromium(149, "Macintosh; Intel Mac OS X 10_15_7", "macOS"),
    _chromium(148, "Macintosh; Intel Mac OS X 10_15_7", "macOS"),
    _chromium(149, "X11; Linux x86_64", "Linux"),
    _chromium(149, "Windows NT 10.0; Win64; x64", "Windows", edge=True),
    _chromium(149, "Linux; Android 10; K", "Android", mobile=True),
    UaProfile(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:145.0) Gecko/20100101 Firefox/145.0",
        "firefox", "Windows",
    ),
    UaProfile(
        "Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0",
        "firefox", "Linux",
    ),
    UaProfile(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15",
        "safari", "macOS",
    ),
    UaProfile(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1",
        "safari", "iOS", mobile=True,
    ),
)

LANGUAGES: tuple[str, ...] = (
    "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
    "en-US,en;q=0.9",
    "uz-UZ,uz;q=0.9,ru;q=0.8,en;q=0.7",
    "en-GB,en;q=0.9,ru;q=0.6",
    "ru,en-US;q=0.9,en;q=0.8",
)

ACCEPT_HTML = (
    "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,"
    "image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7"
)
ACCEPT_MEDIA = "audio/webm,audio/ogg,audio/wav,audio/*;q=0.9,application/ogg;q=0.7,video/*;q=0.6,*/*;q=0.5"

_GEO_MARKERS = (
    "not available in your country",
    "unavailable in your region",
    "access denied in your region",
    "blocked in your country",
)

# Strong signals only: a page that is *about* a challenge, not one that merely
# embeds a captcha widget in a comment form.
_CHALLENGE_MARKERS = (
    "<title>just a moment",
    "cf-browser-verification",
    "/cdn-cgi/challenge-platform/",
    "attention required! | cloudflare",
    "checking your browser before accessing",
    "enable javascript and cookies to continue",
    "ddos-guard",
    *_GEO_MARKERS,
)


def looks_like_geo_block(html: str) -> bool:
    head = html[:30_000].lower()
    return any(marker in head for marker in _GEO_MARKERS)


def looks_like_challenge(html: str) -> bool:
    head = html[:30_000].lower()
    return any(marker in head for marker in _CHALLENGE_MARKERS)


_META_CHARSET = re.compile(rb"<meta[^>]+charset=[\"']?\s*([A-Za-z0-9_\-]{3,30})", re.IGNORECASE)


def decode_page(raw: bytes, header_charset: str | None) -> str:
    """Decode a page: the header's charset, else the ``<meta>`` one, else UTF-8.

    Regional pages are often windows-1251 with the charset only declared in the
    markup; decoding those as UTF-8 turns every title into noise.
    """
    candidates = [header_charset]
    meta = _META_CHARSET.search(raw[:4096])
    if meta:
        candidates.append(meta.group(1).decode("ascii", "ignore"))
    candidates.append("utf-8")
    for name in candidates:
        if not name:
            continue
        try:
            return raw.decode(name, errors="strict" if name != "utf-8" else "replace")
        except (LookupError, UnicodeDecodeError):
            continue
    return raw.decode("utf-8", errors="replace")


@dataclass
class Identity:
    ident: int
    profile: UaProfile
    language: str
    proxy: str | None
    max_uses: int
    uses: int = 0
    client: httpx.AsyncClient | None = field(default=None, repr=False)


@dataclass
class _Proxy:
    url: str
    cooldown_until: float = 0.0
    failures: int = 0


@dataclass
class FetchedPage:
    url: str
    status: int
    text: str
    elapsed_ms: float
    identity: int


# --------------------------------------------------------------------------- #
# circuit breaker
# --------------------------------------------------------------------------- #
class CircuitBreaker:
    """closed -> open after ``threshold`` consecutive failures -> half-open trial."""

    def __init__(
        self,
        threshold: int = 5,
        open_seconds: float = 20.0,
        max_open_seconds: float = 300.0,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self.threshold = threshold
        self.base_open = open_seconds
        self.max_open = max_open_seconds
        self._clock = clock
        self.failures = 0
        self.state = "closed"
        self._until = 0.0
        self._open_for = open_seconds
        self._trial = False

    def allow(self) -> bool:
        if self.state == "closed":
            return True
        if self.state == "open":
            if self._clock() < self._until:
                return False
            self.state = "half_open"
            self._trial = True
            return True
        # half-open: exactly one trial request at a time
        if self._trial:
            return False
        self._trial = True
        return True

    def success(self) -> None:
        self.failures = 0
        self.state = "closed"
        self._trial = False
        self._open_for = self.base_open

    def failure(self) -> None:
        self.failures += 1
        self._trial = False
        if self.state == "half_open" or self.failures >= self.threshold:
            self.state = "open"
            self._until = self._clock() + self._open_for
            self._open_for = min(self._open_for * 2, self.max_open)

    def retry_in(self) -> float:
        return max(0.0, self._until - self._clock()) if self.state == "open" else 0.0


# --------------------------------------------------------------------------- #
# fetcher
# --------------------------------------------------------------------------- #
TransportFactory = Callable[[Identity], "httpx.AsyncBaseTransport | None"]
UrlGuard = Callable[[str], Awaitable[None]]


class SourceFetcher:
    def __init__(
        self,
        origin: str,
        *,
        proxies: tuple[str, ...] = (),
        timeout: float = 12.0,
        min_interval: float = 0.25,
        concurrency: int = 3,
        max_bytes: int = 1_500_000,
        retries: int = 2,
        transport_factory: TransportFactory | None = None,
        url_guard: UrlGuard | None = assert_public_url,
        rng: random.Random | None = None,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
        breaker: CircuitBreaker | None = None,
    ) -> None:
        self.origin = origin.rstrip("/")
        self.timeout = timeout
        self.min_interval = min_interval
        self.max_bytes = max_bytes
        self.retries = retries
        self._transport_factory = transport_factory
        self._guard = url_guard
        self._rng = rng or random.Random()
        self._clock = clock
        self._sleep = sleep
        self._gate = asyncio.Semaphore(max(1, concurrency))
        self._next_slot = 0.0
        self._proxies = [_Proxy(url) for url in proxies if url]
        self._identity_seq = 0
        self._current: Identity | None = None
        self.breaker = breaker or CircuitBreaker(clock=clock)
        self._encoding = "gzip, deflate, br" if importlib.util.find_spec("brotli") else "gzip, deflate"
        # counters for /status and tests
        self.ok = 0
        self.blocked = 0
        self.errors = 0
        self.last_ok_at: float | None = None
        self.last_error: str | None = None
        #: Listings that answered 404 with nothing in the body: "no results", not a fault.
        self.not_found = 0
        self.last_not_found_at: float | None = None
        self._last_breaker_log = 0.0

    # ------------------------------------------------------------------ identities
    def _pick_proxy(self) -> str | None:
        now = self._clock()
        live = [p for p in self._proxies if p.cooldown_until <= now]
        if not live:
            return None  # every proxy is cooling: go direct rather than fail
        return self._rng.choice(live).url

    def _new_identity(self) -> Identity:
        self._identity_seq += 1
        return Identity(
            ident=self._identity_seq,
            profile=self._rng.choice(UA_PROFILES),
            language=self._rng.choice(LANGUAGES),
            proxy=self._pick_proxy(),
            max_uses=self._rng.randint(15, 35),
        )

    def identity(self, *, fresh: bool = False) -> Identity:
        current = self._current
        if fresh or current is None or current.uses >= current.max_uses:
            if current is not None and current.client is not None:
                self._close_later(current.client)
            current = self._current = self._new_identity()
        return current

    @staticmethod
    def _close_later(client: httpx.AsyncClient) -> None:
        with contextlib.suppress(RuntimeError):
            asyncio.get_running_loop().create_task(client.aclose())

    def _retire(self, ident: Identity, *, blocked: bool) -> None:
        """Drop an identity; its proxy cools down, longer when it was blocked."""
        if ident.proxy:
            base = 120.0 if blocked else 30.0
            for proxy in self._proxies:
                if proxy.url == ident.proxy:
                    proxy.failures += 1
                    proxy.cooldown_until = self._clock() + min(900.0, base * (2 ** min(proxy.failures - 1, 3)))
        if self._current is ident:
            if ident.client is not None:
                self._close_later(ident.client)
                ident.client = None
            self._current = None

    def _client(self, ident: Identity) -> httpx.AsyncClient:
        if ident.client is None or ident.client.is_closed:
            transport = self._transport_factory(ident) if self._transport_factory else None
            kwargs: dict[str, object] = {}
            if transport is None:
                kwargs["http2"] = True
                if ident.proxy:
                    kwargs["proxy"] = ident.proxy
            hooks = {"request": [self._on_request]} if self._guard else {}
            ident.client = httpx.AsyncClient(
                timeout=httpx.Timeout(self.timeout, connect=min(5.0, self.timeout)),
                follow_redirects=True,
                max_redirects=4,
                limits=httpx.Limits(max_connections=128, max_keepalive_connections=64, keepalive_expiry=30),
                transport=transport,
                event_hooks=hooks,  # type: ignore[arg-type]
                **kwargs,  # type: ignore[arg-type]
            )
        return ident.client

    async def _on_request(self, request: httpx.Request) -> None:
        # Runs for the first request and for every redirect hop.
        if self._guard is not None:
            await self._guard(str(request.url))

    # ------------------------------------------------------------------ headers
    def document_headers(self, ident: Identity, referer: str | None) -> dict[str, str]:
        profile = ident.profile
        headers = {
            "User-Agent": profile.ua,
            "Accept": ACCEPT_HTML,
            "Accept-Language": ident.language,
            "Accept-Encoding": self._encoding,
            "Upgrade-Insecure-Requests": "1",
            "Sec-Fetch-Dest": "document",
            "Sec-Fetch-Mode": "navigate",
            "Sec-Fetch-Site": "same-origin" if referer else "none",
            "Sec-Fetch-User": "?1",
        }
        if referer:
            headers["Referer"] = referer
        if profile.family == "chromium":
            headers["sec-ch-ua"] = profile.brands
            headers["sec-ch-ua-mobile"] = "?1" if profile.mobile else "?0"
            headers["sec-ch-ua-platform"] = f'"{profile.platform}"'
        if ident.uses:
            headers["Cache-Control"] = "max-age=0"
        return headers

    def media_headers(self, *, start: int = 0) -> dict[str, str]:
        """Headers an ``<audio>`` element sends, for downloading a track."""
        ident = self.identity()
        headers = {
            "User-Agent": ident.profile.ua,
            "Accept": ACCEPT_MEDIA,
            "Accept-Language": ident.language,
            # Browsers ask media for identity encoding so byte offsets stay exact.
            "Accept-Encoding": "identity;q=1, *;q=0",
            "Range": f"bytes={max(0, start)}-",
            "Referer": f"{self.origin}/",
            "Sec-Fetch-Dest": "audio",
            "Sec-Fetch-Mode": "no-cors",
            "Sec-Fetch-Site": "cross-site",
        }
        if ident.profile.family == "chromium":
            headers["sec-ch-ua"] = ident.profile.brands
            headers["sec-ch-ua-mobile"] = "?1" if ident.profile.mobile else "?0"
            headers["sec-ch-ua-platform"] = f'"{ident.profile.platform}"'
        return headers

    # ------------------------------------------------------------------ pacing
    async def _pace(self) -> None:
        if self.min_interval <= 0:
            return
        now = self._clock()
        slot = max(now, self._next_slot)
        self._next_slot = slot + self.min_interval * self._rng.uniform(1.0, 1.4)
        if slot > now:
            await self._sleep(slot - now)

    def _backoff(self, attempt: int) -> float:
        return min(4.0, 0.4 * (2**attempt)) * self._rng.uniform(0.7, 1.3)

    # ------------------------------------------------------------------ public
    def absolute(self, url_or_path: str) -> str:
        """Resolve against the origin and refuse anything that leaves it."""
        url = urljoin(f"{self.origin}/", url_or_path)
        parts = urlsplit(url)
        if f"{parts.scheme}://{parts.netloc}" != self.origin:
            raise SourceUnavailable("Address is outside the source.")
        return url

    async def get_html(
        self,
        url_or_path: str,
        *,
        referer: str | None = None,
        retries: int | None = None,
        allow_404: bool = True,
        listing: bool = False,
    ) -> FetchedPage:
        url = self.absolute(url_or_path)
        if not self.breaker.allow():
            now = self._clock()
            if now - self._last_breaker_log >= 30.0:
                self._last_breaker_log = now
                log.warning(
                    "primary source skipped while circuit breaker is open",
                    extra={"extra_fields": {
                        "reason": self.last_error or "breaker_open",
                        "breaker": self.breaker.state,
                        "retry_in_s": round(self.breaker.retry_in(), 1),
                    }},
                )
            raise SourceUnavailable("The source is cooling down.", code=self.last_error or "breaker_open")
        attempts = (self.retries if retries is None else retries) + 1
        last: Exception | None = None
        async with self._gate:
            for attempt in range(attempts):
                await self._pace()
                ident = self.identity(fresh=isinstance(last, SourceBlocked))
                try:
                    page = await asyncio.wait_for(
                        self._fetch_once(ident, url, referer, allow_404=allow_404, listing=listing),
                        timeout=self.timeout + 3.0,
                    )
                except SourceBlocked as exc:
                    last = exc
                    self.blocked += 1
                    self.last_error = exc.code if exc.code != "source_blocked" else "blocked"
                    self._retire(ident, blocked=True)
                except (httpx.TimeoutException, asyncio.TimeoutError) as exc:
                    last = exc
                    self.errors += 1
                    self.last_error = "timeout"
                    if ident.proxy:
                        self._retire(ident, blocked=False)
                except (httpx.TransportError, httpx.DecodingError, httpx.TooManyRedirects) as exc:
                    last = exc
                    self.errors += 1
                    self.last_error = type(exc).__name__
                    if ident.proxy:
                        self._retire(ident, blocked=False)
                except UnsafeUrl as exc:
                    last = SourceUnavailable(exc.message, code=exc.code)
                    self.errors += 1
                    self.last_error = exc.code
                    break
                except SourceUnavailable as exc:
                    last = exc
                    self.errors += 1
                    self.last_error = exc.code
                else:
                    ident.uses += 1
                    self.ok += 1
                    self.last_ok_at = time.time()
                    self.last_error = None
                    self.breaker.success()
                    return page
                if attempt < attempts - 1:
                    await self._sleep(self._backoff(attempt))
        self.breaker.failure()
        fields: dict[str, object] = {
            "reason": self.last_error or "unavailable",
            "attempts": attempts,
            "breaker": self.breaker.state,
            "proxies": len(self._proxies),
        }
        if isinstance(last, SourceUnavailable):
            if last.http_status is not None:
                fields["status"] = last.http_status
            if last.body_bytes:
                fields["bytes"] = last.body_bytes
            if last.content_type:
                fields["content_type"] = last.content_type
        if isinstance(last, SourceBlocked):
            log.warning("primary source refused or blocked request", extra={"extra_fields": fields})
            raise last
        log.warning("primary source request failed", extra={"extra_fields": fields})
        raise SourceUnavailable(
            "The source did not answer.",
            code=self.last_error or "source_unavailable",
        ) from last

    @contextlib.asynccontextmanager
    async def open_media(self, url: str, *, start: int = 0) -> AsyncIterator[httpx.Response]:
        """Stream an audio file with browser-like headers (checked as public)."""
        ident = self.identity()
        client = self._client(ident)
        headers = self.media_headers(start=start)
        async with client.stream("GET", url, headers=headers) as response:
            yield response

    async def _read_body(self, response: httpx.Response) -> tuple[bytes, str]:
        chunks: list[bytes] = []
        size = 0
        async for chunk in response.aiter_bytes():
            size += len(chunk)
            if size > self.max_bytes:
                break  # a truncated page still parses; an unbounded one is a risk
            chunks.append(chunk)
        raw = b"".join(chunks)
        return raw, decode_page(raw, response.charset_encoding)

    async def _fetch_once(
        self,
        ident: Identity,
        url: str,
        referer: str | None,
        *,
        allow_404: bool = True,
        listing: bool = False,
    ) -> FetchedPage:
        started = time.perf_counter()
        client = self._client(ident)
        headers = self.document_headers(ident, referer)
        async with client.stream("GET", url, headers=headers) as response:
            status = response.status_code
            ctype = (response.headers.get("content-type") or "").split(";", 1)[0].strip().lower()[:60]
            retry_after = response.headers.get("retry-after", "")
            if status == 451:
                raise SourceBlocked(
                    "Source refused the request (451).",
                    code="geo_blocked",
                    http_status=451,
                    content_type=ctype,
                )
            if status in (403, 429, 503) or response.headers.get("cf-mitigated"):
                if retry_after.isdigit() and int(retry_after) <= 5:
                    await self._sleep(int(retry_after))
                code = "rate_limited" if status == 429 else (f"http_{status}" if status in (403, 503) else "blocked")
                raise SourceBlocked(
                    f"Source refused the request ({status}).",
                    code=code,
                    http_status=status,
                    content_type=ctype,
                )
            if status in (404, 410):
                raw, text = await self._read_body(response)
                if looks_like_challenge(text):
                    raise SourceBlocked(
                        f"Source served a challenge page ({status}).",
                        code="geo_blocked" if looks_like_geo_block(text) else "blocked",
                        http_status=status,
                        body_bytes=len(raw),
                        content_type=ctype,
                    )
                if listing:
                    # A listing answered 404. Hand the body to the parser instead of
                    # raising: an empty body is this *query* having no results, and a body
                    # with playable rows is a crawler deterrent worth salvaging. Raising
                    # here, and counting it as a failure, is what opened the shared
                    # breaker on ordinary searches ("breaker: open / last_error: http_404")
                    # and took the whole catalogue down until the cooldown expired.
                    if not text.strip():
                        self.not_found += 1
                        self.last_not_found_at = time.time()
                    return FetchedPage(url, status, text, (time.perf_counter() - started) * 1000, ident.ident)
                if not allow_404:
                    raise SourceBlocked(
                        f"Source rejected listing request ({status}).",
                        code=f"http_{status}",
                        http_status=status,
                        body_bytes=len(raw),
                        content_type=ctype,
                    )
                return FetchedPage(url, 404, "", (time.perf_counter() - started) * 1000, ident.ident)
            if status >= 400:
                raise SourceUnavailable(
                    f"Source answered {status}.",
                    code=f"http_{status}",
                    http_status=status,
                    content_type=ctype,
                )
            raw, text = await self._read_body(response)
        if looks_like_challenge(text):
            raise SourceBlocked(
                "Source served a challenge page.",
                code="geo_blocked" if looks_like_geo_block(text) else "blocked",
                http_status=status,
                body_bytes=len(raw),
                content_type=ctype,
            )
        return FetchedPage(url, status, text, (time.perf_counter() - started) * 1000, ident.ident)

    # ------------------------------------------------------------------ introspection
    def snapshot(self) -> dict[str, object]:
        now = self._clock()
        return {
            "breaker": self.breaker.state,
            "retry_in_s": round(self.breaker.retry_in(), 1),
            "ok": self.ok,
            "blocked": self.blocked,
            "errors": self.errors,
            "last_error": self.last_error,
            "not_found": self.not_found,
            "last_not_found_age_s": round(time.time() - self.last_not_found_at, 1) if self.last_not_found_at else None,
            "last_ok_age_s": round(time.time() - self.last_ok_at, 1) if self.last_ok_at else None,
            "proxies": len(self._proxies),
            "proxies_cooling": sum(1 for p in self._proxies if p.cooldown_until > now),
        }

    async def aclose(self) -> None:
        if self._current is not None and self._current.client is not None:
            await self._current.client.aclose()
        self._current = None
