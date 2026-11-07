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


def make_stream_url(settings: Settings, track_id: str, sid: str) -> str:
    expires = int(time.time()) + settings.stream_token_ttl_seconds
    sig = stream_signature(settings.session_secret, track_id, sid, expires)
    return f"/api/v1/stream/{track_id}?s={sid}&exp={expires}&sig={sig}"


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
    value = value.strip().rstrip("/")
    if "://" not in value:
        value = f"https://{value}"
    return value.lower()


def origin_allowed(settings: Settings, origin: str | None, referer: str | None) -> bool:
    if not settings.enforce_origin or not settings.allowed_origins:
        return True
    allowed = {normalise_origin(o) for o in settings.allowed_origins}
    for candidate in (origin, referer):
        if not candidate:
            continue
        if candidate == "null":
            continue
        try:
            normalised = normalise_origin(candidate.split("/")[:3] and "/".join(candidate.split("/")[:3]))
        except Exception:  # noqa: BLE001 - malformed headers must not 500
            continue
        if normalised in allowed:
            return True
        # Allow any localhost port in development so previews work unchanged.
        if settings.environment != "production" and "localhost" in normalised or settings.environment != "production" and "127.0.0.1" in normalised:
            return True
    return False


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
