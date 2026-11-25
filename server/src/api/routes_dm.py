"""Direct messages: conversations, text/track/media messages, 2-day media TTL."""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, File, Form, Query, UploadFile
from fastapi.responses import FileResponse

from ..core.errors import InvalidRequest, NotFound
from .deps import ServicesDep, UserDep, _need, require_origin_header

router = APIRouter(dependencies=[Depends(require_origin_header)])


def _dm(services: ServicesDep):
    return _need(services.dm, "dm")


@router.get("/dm/conversations")
async def list_conversations(services: ServicesDep, user: UserDep, limit: int = Query(30, ge=1, le=100)) -> dict[str, Any]:
    return {"items": await _dm(services).list_conversations(user.id, limit=limit)}


@router.post("/dm/conversations/with/{other_user_id}")
async def get_or_create_conversation(other_user_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    try:
        return await _dm(services).get_or_create_direct(user.id, other_user_id)
    except ValueError as exc:
        raise InvalidRequest(str(exc)) from exc


@router.get("/dm/conversations/{conversation_id}/messages")
async def list_messages(
    conversation_id: str,
    services: ServicesDep,
    user: UserDep,
    limit: int = Query(50, ge=1, le=100),
    before: int | None = Query(None),
) -> dict[str, Any]:
    try:
        items = await _dm(services).list_messages(conversation_id, user.id, limit=limit, before=before)
    except ValueError as exc:
        raise NotFound(str(exc)) from exc
    return {"items": items}


@router.post("/dm/conversations/{conversation_id}/messages")
async def send_message(conversation_id: str, body: dict[str, Any], services: ServicesDep, user: UserDep) -> dict[str, Any]:
    dm = _dm(services)
    kind = str(body.get("kind") or "text")
    try:
        if kind == "text":
            msg = await dm.send_text(conversation_id, user.id, str(body.get("body") or ""))
        elif kind == "track":
            msg = await dm.send_track(conversation_id, user.id, str(body.get("track_id") or ""), str(body.get("body") or ""))
        else:
            raise InvalidRequest("Unsupported message kind")
    except ValueError as exc:
        raise InvalidRequest(str(exc)) from exc
    return {"ok": True, "message": msg}


@router.post("/dm/conversations/{conversation_id}/media")
async def send_media(
    conversation_id: str,
    services: ServicesDep,
    user: UserDep,
    kind: str = Form(...),
    file: UploadFile = File(...),
) -> dict[str, Any]:
    dm = _dm(services)
    data = await file.read()
    mime = file.content_type or "application/octet-stream"
    if kind == "image" and not mime.startswith("image/"):
        raise InvalidRequest("Image file required")
    if kind == "audio" and not (mime.startswith("audio/") or mime.startswith("video/webm")):
        raise InvalidRequest("Audio file required")
    try:
        msg = await dm.send_media(conversation_id, user.id, kind=kind, data=data, mime=mime, filename=file.filename or "upload")
    except ValueError as exc:
        raise InvalidRequest(str(exc)) from exc
    return {"ok": True, "message": msg}


@router.post("/dm/conversations/{conversation_id}/read")
async def mark_read(conversation_id: str, services: ServicesDep, user: UserDep) -> dict[str, Any]:
    try:
        await _dm(services).mark_read(conversation_id, user.id)
    except ValueError as exc:
        raise NotFound(str(exc)) from exc
    return {"ok": True}


@router.get("/dm/media/{message_id}")
async def get_media(message_id: str, services: ServicesDep, user: UserDep):
    try:
        path, mime = await _dm(services).get_media(message_id, user.id)
    except ValueError as exc:
        raise NotFound(str(exc)) from exc
    return FileResponse(path, media_type=mime, headers={"Cache-Control": "private, max-age=300"})
