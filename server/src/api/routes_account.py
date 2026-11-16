"""Accounts: email and password, instant access, history and likes.

Deliberately small. There is no phone number, no social sign-in and no email
verification: registering signs you in. The browser keeps the returned token and
sends it in ``X-Auth-Token`` (never ``Authorization``, which the API already reads
as a session token for other clients).

Credential failures use 401 with their own error codes (``invalid_credentials``,
``auth_invalid``). The web client treats only ``session_*`` codes as "refresh the
anonymous session", so a wrong password does not trigger a pointless refresh loop.
"""

from __future__ import annotations

import logging
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Header, Response

from ..core.errors import AuthRequired, NotFound
from ..models.schemas import (
    AccountLibrary,
    AccountUser,
    AuthResponse,
    Credentials,
    EventBatch,
    MeResponse,
    PasswordConfirm,
    ProfileUpdate,
    SyncSnapshot,
)
from ..services.accounts import AccountService
from ..services.avatar import avatar_svg, valid_seed
from .deps import ClientDep, ServicesDep, UserDep, _need, require_origin_header

log = logging.getLogger("auralis.account")

router = APIRouter(dependencies=[Depends(require_origin_header)])

AVATAR_HEADERS = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Type": "image/svg+xml",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
}


def _accounts(services: Any) -> AccountService:
    return _need(services.accounts, "accounts")


def _throttle(services: Any, client: Any) -> None:
    if services.auth_limiter is not None:
        services.auth_limiter.check(f"auth:{client.ip}")


def _auth_response(user: Any, token: str, expires_at: int) -> AuthResponse:
    return AuthResponse(token=token, expires_at=expires_at, user=AccountUser(**user.public()))


@router.post("/auth/register", response_model=AuthResponse)
async def register(services: ServicesDep, client: ClientDep, body: Credentials) -> AuthResponse:
    """Create an account and sign in. The display name comes from the email prefix."""
    _throttle(services, client)
    user, token, expires = await _accounts(services).register(
        body.email, body.password, label=client.user_agent
    )
    return _auth_response(user, token, expires)


@router.post("/auth/login", response_model=AuthResponse)
async def login(services: ServicesDep, client: ClientDep, body: Credentials) -> AuthResponse:
    _throttle(services, client)
    user, token, expires = await _accounts(services).login(body.email, body.password, label=client.user_agent)
    return _auth_response(user, token, expires)


@router.post("/auth/logout", response_model=dict)
async def logout(
    services: ServicesDep,
    x_auth: Annotated[str | None, Header(alias="X-Auth-Token")] = None,
) -> dict[str, bool]:
    if not x_auth:
        raise AuthRequired("Sign in to continue.")
    await _accounts(services).logout(x_auth.strip())
    return {"ok": True}


@router.post("/me/delete", response_model=dict)
async def delete_me(services: ServicesDep, client: ClientDep, user: UserDep, body: PasswordConfirm) -> dict[str, bool]:
    """Delete the signed-in account and all of its data. Needs the password again."""
    _throttle(services, client)
    await _accounts(services).delete_account(user.id, body.password)
    return {"ok": True}


@router.get("/me", response_model=MeResponse)
async def me(services: ServicesDep, client: ClientDep, user: UserDep) -> MeResponse:
    library = await _accounts(services).library(user.id)
    return MeResponse(user=AccountUser(**user.public()), library=AccountLibrary(**library))


@router.patch("/me", response_model=AccountUser)
async def update_me(
    services: ServicesDep, client: ClientDep, user: UserDep, body: ProfileUpdate
) -> AccountUser:
    """Update the signed-in user's display name and/or avatar look."""
    _throttle(services, client)
    updated = await _accounts(services).update_profile(
        user.id,
        display_name=body.display_name,
        avatar_seed=body.avatar_seed,
    )
    log.info("profile updated", extra={"extra_fields": {"user": user.id}})
    return AccountUser(**updated.public())


@router.post("/me/events", response_model=dict)
async def events(services: ServicesDep, client: ClientDep, user: UserDep, body: EventBatch) -> dict[str, int]:
    """Listening history, playback duration, likes and searches, in batches of up to 100.

    A play event carries a client-generated id, so sending the same play again (a
    retry, or a progress update) updates it instead of counting twice. Events that
    fail validation are skipped and counted, never rejected: the browser has no way
    to repair them and would only retry forever.
    """
    return await _accounts(services).record_events(user.id, body.events)


@router.post("/me/sync", response_model=AccountLibrary)
async def sync(services: ServicesDep, client: ClientDep, user: UserDep, body: SyncSnapshot) -> AccountLibrary:
    """Merge the browser's local library into the account (a union; nothing is deleted)."""
    library = await _accounts(services).sync(user.id, body.model_dump())
    return AccountLibrary(**library)


@router.get("/avatar/{seed}.svg")
async def avatar(seed: str) -> Response:
    """A generated vector avatar. The seed is a hash, so it is stable and unguessable."""
    if not valid_seed(seed):
        raise NotFound("Avatar not found.")
    return Response(content=avatar_svg(seed), media_type="image/svg+xml", headers=AVATAR_HEADERS)

