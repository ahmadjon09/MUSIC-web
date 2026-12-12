"""Sessions, signed stream links, origin validation and Turnstile verification.

Threat model (documented in docs/DECISIONS.md): there is no login, so nothing is
unforgeable. These layers make casual scraping and hotlinking expensive:

1. Origin/Referer allowlist      — browsers cannot forge it, scripts pay to spoof it
2. Turnstile-issued sessions     — a human-cost gate, bound to IP-subnet + UA
3. Signed, expiring stream links — unshareable, useless after minutes
4. Token buckets + byte budgets  — bounded blast radius
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import ipaddress
import json
import secrets
import time
from dataclasses import dataclass
from typing import Any

import httpx

from .config import Settings, get_settings
from .errors import ForbiddenOrigin, SessionInvalid, SessionRequired, StreamLinkInvalid

TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


# --------------------------------------------------------------------------- #
# helpers
# --------------------------------------------------------------------------- #
def _b64e(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64d(text: str) -> bytes:
    padding = "=" * (-len(text) % 4)
    return base64.urlsafe_b64decode(text + padding)


def _sign(secret: str, message: str) -> str:
    return _b64e(hmac.new(secret.encode(), message.encode(), hashlib.sha256).digest())


def client_ip(headers: dict[str, str], fallback: str | None) -> str:
    """Return the caller's IP, taking the *right-most* X-Forwarded-For entry.

    HF Spaces appends the real peer to X-Forwarded-For; anything to the left was
    supplied by the client and must never be trusted (that is the spoofing trick).
    """
    xff = headers.get("x-forwarded-for", "")
    if xff:
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        if parts:
            candidate = parts[-1]
            try:
                ipaddress.ip_address(candidate)
                return candidate
            except ValueError:
                pass
    real = headers.get("x-real-ip", "")
    if real:
        try:
            ipaddress.ip_address(real.strip())
            return real.strip()
        except ValueError:
            pass
    return fallback or "0.0.0.0"


def ip_prefix(ip: str) -> str:
    """Network prefix used for binding: /24 for IPv4, /48 for IPv6."""
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if addr.version == 4:
        return str(ipaddress.ip_network(f"{addr}/24", strict=False))
    return str(ipaddress.ip_network(f"{addr}/48", strict=False))


def fingerprint(ip: str, user_agent: str) -> str:
    material = f"{ip_prefix(ip)}|{user_agent[:180]}"
    return hashlib.sha256(material.encode()).hexdigest()[:32]


# --------------------------------------------------------------------------- #
# sessions
# --------------------------------------------------------------------------- #
@dataclass(slots=True)
class Session:
    sid: str
    fingerprint: str
    issued_at: int
    expires_at: int
    verified: bool

    @property
    def ttl(self) -> int:
        return max(0, self.expires_at - int(time.time()))


class SessionStore:
    """In-memory session registry (single-process Space; see DECISIONS D12)."""

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or get_settings()
        self._sessions: dict[str, Session] = {}

    def _prune(self) -> None:
        now = int(time.time())
        expired = [sid for sid, s in self._sessions.items() if s.expires_at <= now]
        for sid in expired:
            self._sessions.pop(sid, None)
        # Hard cap keeps memory bounded even under a session-churn attack.
        if len(self._sessions) > 50_000:
            for sid in list(self._sessions)[: len(self._sessions) - 50_000]:
                self._sessions.pop(sid, None)

    def issue(self, ip: str, user_agent: str, *, verified: bool) -> tuple[str, Session]:
        self._prune()
        sid = secrets.token_urlsafe(16)
        now = int(time.time())
        session = Session(
            sid=sid,
            fingerprint=fingerprint(ip, user_agent),
            issued_at=now,
            expires_at=now + self.settings.session_ttl_seconds,
            verified=verified,
        )
        self._sessions[sid] = session
        return self._encode(session), session

    def _encode(self, session: Session) -> str:
        payload = {
            "sid": session.sid,
            "fp": session.fingerprint,
            "iat": session.issued_at,
            "exp": session.expires_at,
            "ver": int(session.verified),
        }
        body = _b64e(json.dumps(payload, separators=(",", ":")).encode())
        return f"{body}.{_sign(self.settings.session_secret, body)}"

    def decode(self, token: str, ip: str, user_agent: str) -> Session:
        try:
            body, signature = token.rsplit(".", 1)
        except ValueError as exc:
            raise SessionInvalid("Malformed session token.") from exc
        expected = _sign(self.settings.session_secret, body)
        if not hmac.compare_digest(expected, signature):
            raise SessionInvalid("Session signature mismatch.")
        try:
            payload: dict[str, Any] = json.loads(_b64d(body))
        except (ValueError, json.JSONDecodeError) as exc:
            raise SessionInvalid("Malformed session payload.") from exc
        if int(payload.get("exp", 0)) <= int(time.time()):
            raise SessionInvalid("Session expired.")
        # The token must still exist server-side: revocation is instant.
        live = self._sessions.get(payload.get("sid", ""))
        if live is None:
            raise SessionInvalid("Session is no longer active.")
        if live.fingerprint != payload.get("fp"):
            raise SessionInvalid("Session fingerprint changed.")
        if fingerprint(ip, user_agent) != live.fingerprint:
            raise SessionInvalid("Session is bound to another client.")
        return live

    def revoke(self, sid: str) -> None:
        self._sessions.pop(sid, None)

    def count(self) -> int:
        return len(self._sessions)


# --------------------------------------------------------------------------- #
# signed stream links
# --------------------------------------------------------------------------- #
def stream_signature(secret: str, track_id: str, sid: str, expires: int) -> str:
    return _sign(secret, f"stream:{track_id}:{sid}:{expires}")


def make_stream_url(
    settings: Settings, track_id: str, sid: str, expires: int | None = None, *, quality: str = "low"
) -> str:
    expires = expires if expires is not None else int(time.time()) + settings.stream_token_ttl_seconds
    sig = stream_signature(settings.session_secret, track_id, sid, expires)
    # The rung is a selector, not a credential: both rungs are the same track, and
    # the signature covers the session, not which quality the link names.
    return f"/api/v1/stream/{track_id}?s={sid}&exp={expires}&sig={sig}&q={quality}"


def make_download_url(
    settings: Settings, track_id: str, sid: str, expires: int | None = None, *, quality: str = "low"
) -> str:
    """The same signed link, served as an attachment with a filename."""
    expires = expires if expires is not None else int(time.time()) + settings.stream_token_ttl_seconds
    sig = stream_signature(settings.session_secret, track_id, sid, expires)
    return f"/api/v1/download/{track_id}?s={sid}&exp={expires}&sig={sig}&q={quality}"


def verify_stream_link(settings: Settings, track_id: str, sid: str, expires: str, sig: str) -> None:
    try:
        exp = int(expires)
    except (TypeError, ValueError) as exc:
        raise StreamLinkInvalid("Stream link is malformed.") from exc
    if exp <= int(time.time()):
        raise StreamLinkInvalid("Stream link expired. Re-request the track.")
    expected = stream_signature(settings.session_secret, str(track_id), sid, exp)
    if not hmac.compare_digest(expected, sig):
        raise StreamLinkInvalid("Stream link signature mismatch.")


# --------------------------------------------------------------------------- #
# origin policy
# --------------------------------------------------------------------------- #
def normalise_origin(value: str) -> str:
    """Reduce an origin, URL or ``*.suffix`` pattern to a stable comparison form.

    ``https://Music.example.org/`` -> ``https://music.example.org``
    ``music.example.org``          -> ``https://music.example.org``
    ``*.workers.dev``              -> ``https://*.workers.dev``
    """
    value = value.strip().rstrip("/")
    if not value:
        return ""
    if "://" not in value:
        value = f"https://{value}"
    scheme, _, rest = value.partition("://")
    authority = rest.split("/")[0].split("?")[0].split("#")[0].lower()
    host, _, port = authority.partition(":")
    # Browsers omit the default port; a hand-written allow-list entry often does
    # not. Compare on the canonical form so ``https://site:443`` == ``https://site``.
    if port and not (scheme.lower() == "https" and port == "443") and not (
        scheme.lower() == "http" and port == "80"
    ):
        return f"{scheme.lower()}://{host}:{port}"
    return f"{scheme.lower()}://{host}"


def _origin_pattern_allows(pattern: str, candidate: str) -> bool:
    """Match one allow-list entry against a browser origin.

    A ``*`` label is supported for wildcard sub-domains (``https://*.workers.dev``
    covers every Worker preview URL, which is what a deployment whose hostname is
    issued per build actually needs). A single leading ``*`` may expand into
    several labels, matching how TLS wildcards are commonly understood:
    ``*.example.dev`` matches ``a.b.example.dev`` but never ``example.dev`` or
    ``evil-example.dev``.
    """
    if pattern == candidate:
        return True
    if "*" not in pattern:
        return False
    scheme, sep, host = pattern.partition("://")
    if not sep:
        return False
    c_scheme, c_sep, c_host = candidate.partition("://")
    if not c_sep or c_scheme != scheme:
        return False
    if not host.startswith("*."):
        return False
    suffix = host[1:]  # ".workers.dev"
    return c_host.endswith(suffix) and len(c_host) > len(suffix)


@dataclass(frozen=True, slots=True)
class OriginPolicy:
    """The compiled origin allow-list, shared by CORS and the origin gate.

    Compiled once per process so the two layers can never disagree: if CORS lets
    a page send a request, the origin gate must accept the same request.
    """

    entries: tuple[str, ...] = ()
    enforce: bool = True
    allow_local: bool = False

    @classmethod
    def from_settings(cls, settings: Settings) -> "OriginPolicy":
        return cls(
            entries=tuple(normalise_origin(o) for o in settings.allowed_origins if o.strip()),
            enforce=settings.enforce_origin,
            allow_local=settings.environment != "production",
        )

    @property
    def active(self) -> bool:
        """True when the allow-list is enforced and actually has entries."""
        return self.enforce and bool(self.entries)

    def matches(self, candidate: str | None) -> bool:
        if not candidate:
            return False
        raw = candidate.strip()
        if raw == "null":  # sandboxed iframe / file:// — never allowlisted
            return False
        normalised = normalise_origin(raw)
        if not normalised:
            return False
        for entry in self.entries:
            if _origin_pattern_allows(entry, normalised):
                return True
        # Development only: any localhost/loopback port, so previews that get a
        # random port work without editing the allow-list on every run.
        if self.allow_local:
            _, _, host = normalised.partition("://")
            if host.split(":")[0] in {"localhost", "127.0.0.1", "[::1]"}:
                return True
        return False

    def allows(self, origin: str | None, referer: str | None) -> bool:
        if not self.active:
            return True
        if not origin and not referer:
            # No browser-supplied provenance at all: curl, SSR, uptime checks and
            # the test suite land here. A script that wanted in would simply send
            # a header, so refusing this only breaks legitimate non-browser
            # callers — the allow-list exists to gate *pages*, not to be a wall.
            return True
        return self.matches(origin) or self.matches(referer)


def origin_allowed(settings: Settings, origin: str | None, referer: str | None) -> bool:
    return OriginPolicy.from_settings(settings).allows(origin, referer)


def require_origin(settings: Settings, origin: str | None, referer: str | None) -> None:
    if not origin_allowed(settings, origin, referer):
        raise ForbiddenOrigin("This origin is not allowed to use the API.")


# --------------------------------------------------------------------------- #
# turnstile
# --------------------------------------------------------------------------- #
async def verify_turnstile(
    settings: Settings, token: str, remote_ip: str, *, timeout: float = 8.0
) -> tuple[bool, list[str]]:
    """Verify a Turnstile token server-side. Returns (ok, error_codes)."""
    if not settings.turnstile_secret:
        return True, []
    if not token:
        return False, ["missing-input-response"]
    data = {
        "secret": settings.turnstile_secret,
        "response": token,
        "remoteip": remote_ip,
    }
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(TURNSTILE_VERIFY_URL, data=data)
            payload = resp.json()
    except (httpx.HTTPError, ValueError):
        return False, ["verification_unreachable"]
    if not payload.get("success"):
        return False, list(payload.get("error-codes") or ["invalid-input-response"])
    hostname = (payload.get("hostname") or "").lower()
    if settings.turnstile_expected_hostname and hostname != settings.turnstile_expected_hostname.lower():
        return False, ["hostname_mismatch"]
    return True, []


def require_session_dep_present(settings: Settings) -> None:
    if settings.require_session and not settings.session_secret:
        raise SessionRequired("Session support is misconfigured on this server.")
