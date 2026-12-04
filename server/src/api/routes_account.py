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

import asyncio
import hashlib
import logging
import re
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, Header, Request, Response, UploadFile

from ..core.errors import AuthRequired, InvalidRequest, NotFound
from ..models.schemas import (
    AccountLibrary,
    AccountUser,
    AuthResponse,
    Credentials,
    Registration,
    RegistrationV2,
    DocumentPatch,
    EventBatch,
    MeResponse,
    PasswordConfirm,
    ProfileUpdate,
    SyncSnapshot,
)
from ..services.accounts import AccountService
from ..services.avatar import avatar_svg, valid_seed
from ..services.profile_photo import MAX_UPLOAD_BYTES, SIZES as PHOTO_SIZES
from .deps import ClientDep, ServicesDep, UserDep, _need, require_origin_header

log = logging.getLogger("auralis.account")

router = APIRouter(dependencies=[Depends(require_origin_header)])

AVATAR_HEADERS = {
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Type": "image/svg+xml",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
}


PHOTO_HEADERS = {
    # The address carries the photo's version (``?v=…``), so a photo that is replaced
    # gets a new URL and the old bytes can be kept for a year without going stale.
    "Cache-Control": "public, max-age=31536000, immutable",
    "Content-Type": "image/jpeg",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "cross-origin",
}


def _accounts(services: Any) -> AccountService:
    return _need(services.accounts, "accounts")


_DEVICE = re.compile(r"^[A-Za-z0-9_.:\-]{6,64}$")


def _device_id(raw: str | None) -> str:
    """The browser's own device label, or empty when it sent none or something odd."""
    value = (raw or "").strip()
    return value if _DEVICE.fullmatch(value) else ""


def _throttle(services: Any, client: Any) -> None:
    if services.auth_limiter is not None:
        services.auth_limiter.check(f"auth:{client.ip}")


def _auth_response(user: Any, token: str, expires_at: int) -> AuthResponse:
    return AuthResponse(token=token, expires_at=expires_at, user=AccountUser(**user.public()))


async def _register(
    services: Any, client: Any, body: Registration, device: str
) -> AuthResponse:
    user, token, expires = await _accounts(services).register(
        body.email, body.password, label=client.user_agent, device=device,
        display_name=body.display_name, terms_accepted=body.terms_accepted
    )
    if services.feeds is not None:
        services.feeds.schedule(user.id)
    return _auth_response(user, token, expires)


@router.post("/auth/register", response_model=AuthResponse)
async def register(
    services: ServicesDep,
    client: ClientDep,
    body: Registration,
    x_device: Annotated[str | None, Header(alias="X-Device-Id")] = None,
) -> AuthResponse:
    """Create an account and sign in. The display name comes from the email prefix.

    ``X-Device-Id`` names the browser holding the token (see ``POST /auth/login``).
    """
    _throttle(services, client)
    return await _register(services, client, body, _device_id(x_device))


@router.post("/auth/register-v2", response_model=AuthResponse)
async def register_v2(
    services: ServicesDep, client: ClientDep, body: RegistrationV2,
    x_device: Annotated[str | None, Header(alias="X-Device-Id")] = None,
) -> AuthResponse:
    """Registration with an explicit name and a required consent receipt."""
    _throttle(services, client)
    return await _register(services, client, body, _device_id(x_device))


@router.post("/auth/login", response_model=AuthResponse)
async def login(
    services: ServicesDep,
    client: ClientDep,
    body: Credentials,
    x_device: Annotated[str | None, Header(alias="X-Device-Id")] = None,
) -> AuthResponse:
    """Sign in. ``X-Device-Id`` is a random string the browser generates once and keeps:
    a second sign-in from the same device replaces its token instead of piling up, while
    another device stays signed in."""
    _throttle(services, client)
    user, token, expires = await _accounts(services).login(
        body.email, body.password, label=client.user_agent, device=_device_id(x_device)
    )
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


@router.post("/me/photo", response_model=AccountUser)
async def upload_photo(
    services: ServicesDep,
    client: ClientDep,
    user: UserDep,
    request: Request,
    file: Annotated[UploadFile | None, File()] = None,
) -> AccountUser:
    """Upload a profile photo, cropped to the square the browser framed.

    ``multipart/form-data``: ``file`` (the image) and, optionally, ``x``/``y``/``side``
    (the crop as fractions of the image). The server re-cuts the square from the full
    resolution file, strips every metadata tag, and stores three JPEG sizes; the account
    comes back with the new ``avatar_url``.
    """
    _throttle(services, client)
    form = await request.form()
    crop_x, crop_y, crop_side = form.get("x"), form.get("y"), form.get("side")
    if file is None:
        uploaded = form.get("file")
        if isinstance(uploaded, UploadFile):  # pragma: no cover - depends on the parser
            file = uploaded
    if file is None:
        raise InvalidRequest("Choose a photo to upload.", detail={"field": "photo"})
    # Read one byte past the cap so an oversized body is refused without buffering it all.
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    await file.close()
    if len(data) > MAX_UPLOAD_BYTES:
        raise InvalidRequest(
            f"That photo is too large. Choose one under {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.",
            detail={"field": "photo"},
        )
    updated = await _accounts(services).set_photo(
        user.id, data, crop_x=crop_x, crop_y=crop_y, crop_side=crop_side
    )
    return AccountUser(**updated.public())


@router.delete("/me/photo", response_model=AccountUser)
async def delete_photo(services: ServicesDep, client: ClientDep, user: UserDep) -> AccountUser:
    """Remove the uploaded photo and go back to the generated avatar."""
    _throttle(services, client)
    updated = await _accounts(services).clear_photo(user.id)
    return AccountUser(**updated.public())


@router.get("/profile/photo/{user_id}/{size}.jpg")
async def profile_photo(
    services: ServicesDep,
    user_id: str,
    size: str,
    response: Response,
    if_none_match: Annotated[str | None, Header()] = None,
) -> Response:
    """A listener's uploaded photo. Public like any avatar, gated on the page's Origin.

    Three sizes (``sm`` 64, ``md`` 160, ``lg`` 512) and an ``ETag`` so a repeat view
    costs a 304. A missing photo is a 404, never a placeholder: the client falls back to
    the generated avatar it already has the address of.
    """
    if size not in PHOTO_SIZES:
        raise NotFound("Photo not found.")
    accounts = services.accounts
    found = await asyncio.to_thread(accounts.photos.read, user_id, size) if accounts is not None else None
    if found is None:
        raise NotFound("Photo not found.")
    body, _ = found
    etag = '"' + hashlib.blake2b(body, digest_size=10).hexdigest() + '"'
    headers = dict(PHOTO_HEADERS)
    headers["ETag"] = etag
    if if_none_match and etag in {part.strip() for part in if_none_match.split(",")}:
        return Response(status_code=304, headers=headers)
    response.headers.update(headers)
    return Response(content=body, media_type="image/jpeg", headers=headers)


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



@router.get("/me/state")
async def account_state(services: ServicesDep, user: UserDep, response: Response, version: int | None = None) -> dict:
    from ..services.account_documents import AccountDocuments
    response.headers["Cache-Control"] = "private, no-store"
    return await AccountDocuments(_need(services.db, "database")).read(user.id, version)


@router.patch("/me/state")
async def patch_account_state(services: ServicesDep, user: UserDep, body: DocumentPatch, response: Response) -> dict:
    from ..services.account_documents import AccountDocuments
    response.headers["Cache-Control"] = "private, no-store"
    return await AccountDocuments(_need(services.db, "database")).patch(user.id, body.changes)


@router.post("/media/image")
async def upload_media_image(
    services: ServicesDep,
    client: ClientDep,
    user: UserDep,
    request: Request,
    response: Response,
    file: Annotated[UploadFile | None, File()] = None,
) -> dict[str, str]:
    """Upload a playlist cover or user image, returning a hosted ImgBB URL (or JPEG data URL fallback)."""
    import base64
    from ..services.profile_photo import PhotoRejected, parse_crop, render

    _throttle(services, client)
    if file is None:
        form = await request.form()
        uploaded = form.get("file")
        if isinstance(uploaded, UploadFile):
            file = uploaded
    if file is None:
        raise InvalidRequest("Choose an image to upload.", detail={"field": "file"})
    data = await file.read(MAX_UPLOAD_BYTES + 1)
    await file.close()
    if len(data) > MAX_UPLOAD_BYTES:
        raise InvalidRequest(
            f"That image is too large. Choose one under {MAX_UPLOAD_BYTES // (1024 * 1024)} MB.",
            detail={"field": "file"},
        )
    try:
        rendered, digest = await asyncio.to_thread(render, data, parse_crop(None, None, None))
    except PhotoRejected as exc:
        raise InvalidRequest(exc.message, detail={"field": "file"}) from exc

    response.headers["Cache-Control"] = "private, no-store"
    if services.imgbb is not None and services.imgbb.enabled:
        uploaded = await services.imgbb.upload(rendered["lg"], name=f"cover-{user.id}-{digest[:12]}")
        if uploaded is None:
            raise InvalidRequest(
                "Could not upload image right now. Try again in a moment.",
                detail={"field": "file"},
            )
        return {
            "url": uploaded.url,
            "thumb_url": uploaded.thumb_url,
            "medium_url": uploaded.medium_url,
        }
    if services.settings.environment != "test":
        raise InvalidRequest(
            "Image hosting is not configured on the server (IMGBB_API_KEY missing).",
            detail={"field": "file"},
        )
    encoded = base64.b64encode(rendered["md"]).decode("ascii")
    return {"url": f"data:image/jpeg;base64,{encoded}"}


@router.get("/me/feed")
async def account_feed(services: ServicesDep, user: UserDep, response: Response) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    return await _need(services.feeds, "feeds").get(user.id)


@router.post("/me/feed/refresh")
async def refresh_account_feed(services: ServicesDep, client: ClientDep, user: UserDep, response: Response) -> dict:
    _throttle(services, client)
    response.headers["Cache-Control"] = "private, no-store"
    return await _need(services.feeds, "feeds").get(user.id, refresh=True)
